// analytics.js — portfolio analytics engine
//
// Return methodology note:
// All period returns below are time-weighted (TWR) where possible — they exclude
// the effect of deposits/withdrawals so the numbers reflect investment performance,
// not contribution timing. Two data sources are used, in priority order:
//   1. "twr"   — BMO's own market_change_inception figure (already nets out net
//                deposits/withdrawals at the custodian level). Most accurate.
//   2. "dietz" — Simple Dietz approximation using data/portfolio.json's `cashflows`
//                ledger, for months where BMO's field wasn't captured.
//   3. "raw"   — plain value change, used only when no cash-flow data exists at all
//                for that period (a handful of months from 2022-2023).
// Each monthly return entry carries a `method` field so this is auditable.

const Analytics = {

  // The historical `cashflows` ledger in portfolio.json changes format partway
  // through: entries from 2026-05-31 onward are verified true single-period net
  // flows (cross-checked against actual BMO statement deposits: May $15,000,
  // June $0, July $1,000 — all match exactly). Entries before that date follow
  // an inconsistent/likely YTD-cumulative convention and produce nonsensical
  // results if treated as period flows (verified: they distort 2023-2025 annual
  // returns to implausible -25%/-30%+ figures). Until that older ledger is
  // reconstructed and verified, only the post-2026-05 entries are trusted here.
  _CASHFLOW_LEDGER_RELIABLE_FROM: '2026-05-01',

  _cf(cashflows, date) {
    if (!cashflows || date < this._CASHFLOW_LEDGER_RELIABLE_FROM) return null;
    const v = cashflows[date];
    if (v == null) return 0;
    if (typeof v === 'object') return v.net_cad ?? 0;
    return v;
  },

  _periodReturn(prev, curr, cashflows) {
    if (!prev.total_cad) return { ret: null, method: 'raw' };
    // 0. Club-standard Simple Dietz (see dietz()) whenever both snapshots
    //    carry net_invested_inception, which is every month since inception.
    const dz = this.dietz(prev, curr);
    if (dz) return { ret: dz.ret, method: 'dietz' };
    // 1. Custodian-sourced, cash-flow-exact
    if (prev.market_change_inception != null && curr.market_change_inception != null) {
      const marketGain = curr.market_change_inception - prev.market_change_inception;
      return { ret: marketGain / prev.total_cad, method: 'twr' };
    }
    // 2. Simple Dietz using tracked net cash flow for the period, only where
    //    the ledger is verified reliable (see _CASHFLOW_LEDGER_RELIABLE_FROM)
    const cf = this._cf(cashflows, curr.date);
    if (cf != null) {
      const denom = prev.total_cad + 0.5 * cf;
      if (denom) return { ret: (curr.total_cad - prev.total_cad - cf) / denom, method: cf ? 'dietz' : 'raw' };
    }
    // 3. No reliable cash-flow data for this period — fall back to the
    //    unadjusted value change (same behaviour as before this fix).
    return { ret: (curr.total_cad - prev.total_cad) / prev.total_cad, method: 'raw' };
  },

  // Club-standard period return (Thomas's method, matches the historical
  // dashboards): Simple Dietz between two month-end snapshots.
  //   A = value at start, B = value at end
  //   CF = net contributions during the period (change in net_invested_inception)
  //   I  = B - A - CF  (investment gain, contributions removed)
  //   R  = 2I / (A + B - I)  ==  I / (A + CF/2)
  // Verified: TTM to 2026-07-31 = 19.8%, exactly Thomas's figure.
  dietz(start, end) {
    if (!start || !end || !start.total_cad) return null;
    if (start.net_invested_inception == null || end.net_invested_inception == null) return null;
    const A = start.total_cad, B = end.total_cad;
    const CF = end.net_invested_inception - start.net_invested_inception;
    const I = B - A - CF;
    const denom = A + B - I;
    return denom ? { ret: 2 * I / denom, gain: I, cashflow: CF, startVal: A, endVal: B } : null;
  },

  // Snapshot at or immediately before a date (month-end drift tolerant).
  snapshotAtOrBefore(history, date) {
    const valid = history.filter(s => s.total_cad && s.date <= date);
    return valid.length ? valid[valid.length - 1] : null;
  },

  // Period return ending at `end` snapshot, starting `months` months earlier.
  trailing(history, end, months) {
    const t = new Date(end.date + 'T00:00:00');
    t.setDate(1); t.setMonth(t.getMonth() - months + 1); t.setDate(0); // month-end, N months back
    const startDate = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
    const start = this.snapshotAtOrBefore(history, startDate);
    if (!start || start.date === end.date) return null;
    return this.dietz(start, end);
  },

  ttm(history, end) { return this.trailing(history, end, 12); },

  // ── Deployed capital (Steffie) ────────────────────────────────────
  // Same Dietz formula, but on invested holdings only (cash removed from
  // start/end values). Cash earns ~nothing, so the gain I is the same; the
  // smaller base shows how the money actually put to work performed.
  cashCAD(s) { return (s.cash_cad || 0) + (s.cash_usd || 0) * (s.fx_rate || 1); },

  dietzDeployed(start, end) {
    const dz = this.dietz(start, end);
    if (!dz) return null;
    const Ad = start.total_cad - this.cashCAD(start), Bd = end.total_cad - this.cashCAD(end);
    const denom = Ad + Bd - dz.gain;
    return denom ? { ret: 2 * dz.gain / denom, cashPct: this.cashCAD(end) / end.total_cad } : null;
  },

  // ── Divestments (Steffie) ─────────────────────────────────────────
  // Reconstructed from month-end holdings: a stock held one month and gone
  // the next was exited that month. Proceeds come from the actual sell
  // transactions when on file (May 2026 onward); otherwise the last
  // month-end value is used and flagged as an estimate.
  exits(allPositions, transactions) {
    const by = {};
    for (const p of allPositions) {
      if (!p.ticker || p.ticker.startsWith('Cash')) continue;
      (by[p.date] ||= {})[p.ticker] = p;
    }
    const dates = Object.keys(by).sort();
    const firstDate = dates[0];
    const firstSeen = {};
    const out = [];
    for (let i = 0; i < dates.length; i++) {
      const cur = by[dates[i]];
      // start of the current holding period (resets if a stock is re-bought)
      for (const t in cur) if (i === 0 || !(t in by[dates[i - 1]])) firstSeen[t] = dates[i];
      if (i === 0) continue;
      const prev = by[dates[i - 1]];
      for (const t in prev) {
        if (t in cur) continue;
        const p = prev[t];
        const exitMonth = dates[i].slice(0, 7);
        const sells = (transactions || []).filter(x => x.type === 'sell' && x.ticker === t && x.unit_price
          && x.date > dates[i - 1] && x.date <= dates[i]);
        const actual = sells.length > 0;
        const proceeds = actual ? sells.reduce((s, x) => s + x.amount, 0) : p.current_value;
        const start = firstSeen[t] || firstDate;
        const months = Math.round((new Date(dates[i]) - new Date(start)) / (30.44 * 864e5));
        out.push({
          ticker: t, name: p.name, currency: p.currency, sector: p.sector, shares: p.shares,
          cost: p.total_cost, proceeds, gain: proceeds - p.total_cost,
          ret: p.total_cost ? proceeds / p.total_cost - 1 : null,
          estimated: !actual, exitDate: actual ? sells[sells.length - 1].date : dates[i],
          heldFrom: start, heldSinceBefore: start === firstDate, months
        });
      }
    }
    return out.sort((a, b) => b.exitDate.localeCompare(a.exitDate));
  },

  // ── Benchmarks ────────────────────────────────────────────────────
  // Thomas's method: month-end close of HXT.TO / HXS.TO, return = change in
  // close between the same two month-ends used for the portfolio. Both ETFs
  // are total-return (no distributions), so this is dividends-reinvested, CAD.
  BENCHMARKS: [
    { key: 'b7525', label: '75/25 Blend', sub: '75% TSX 60 · 25% S&P 500', color: '#C07A00' },
    { key: 'b5050', label: '50/50 Blend', sub: '50% TSX 60 · 50% S&P 500', color: '#8844AA' },
    { key: 'tsx',   label: 'TSX 60',      sub: 'HXT.TO', color: '#00A86B' },
    { key: 'spx',   label: 'S&P 500',     sub: 'HXS.TO (CAD)', color: '#6644DD' },
  ],

  benchReturn(bench, startDate, endDate) {
    const c = bench?.closes;
    if (!c || !startDate || !endDate) return null;
    const a = startDate.slice(0, 7), b = endDate.slice(0, 7);
    const tA = c['HXT.TO']?.[a], tB = c['HXT.TO']?.[b], sA = c['HXS.TO']?.[a], sB = c['HXS.TO']?.[b];
    if (tA == null || tB == null || sA == null || sB == null) return null;
    const tsx = tB / tA - 1, spx = sB / sA - 1;
    return { tsx, spx, b7525: 0.75 * tsx + 0.25 * spx, b5050: 0.5 * tsx + 0.5 * spx };
  },

  // Benchmark return over the exact same window as a portfolio Dietz result.
  benchForPeriod(bench, history, end, months) {
    const t = new Date(end.date + 'T00:00:00');
    t.setDate(1); t.setMonth(t.getMonth() - months + 1); t.setDate(0);
    const sd = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
    const start = this.snapshotAtOrBefore(history, sd);
    return start ? this.benchReturn(bench, start.date, end.date) : null;
  },

  benchYTD(bench, history, end) {
    const start = this.snapshotAtOrBefore(history, (parseInt(end.date.slice(0, 4)) - 1) + '-12-31');
    return start ? this.benchReturn(bench, start.date, end.date) : null;
  },

  // Monthly 75/25 returns keyed like heatmapData: { year: { month: ret } }
  benchHeatmap(bench, history, key = 'b7525') {
    const valid = history.filter(s => s.total_cad);
    const map = {};
    for (let i = 1; i < valid.length; i++) {
      const r = this.benchReturn(bench, valid[i - 1].date, valid[i].date);
      if (!r) continue;
      const [y, m] = valid[i].date.split('-');
      (map[y] ||= {})[parseInt(m)] = r[key];
    }
    return map;
  },

  ytd(history, end) {
    const start = this.snapshotAtOrBefore(history, (parseInt(end.date.slice(0, 4)) - 1) + '-12-31');
    return start ? this.dietz(start, end) : null;
  },

  // Annualised return since inception: chain-link the annual Dietz returns
  // (a single Dietz over 6 years is distorted by contribution timing).
  cagr(history) {
    const valid = history.filter(s => s.total_cad);
    if (valid.length < 2) return null;
    const annual = this.annualReturns(history).filter(a => a.ret != null);
    const growth = annual.reduce((g, a) => g * (1 + a.ret), 1);
    const years = (new Date(valid[valid.length - 1].date) - new Date(valid[0].date)) / (365.25 * 864e5);
    if (years <= 0) return null;
    return Math.pow(growth, 1 / years) - 1;
  },

  monthlyReturns(history, cashflows) {
    const returns = [];
    const valid = history.filter(s => s.total_cad);
    for (let i = 1; i < valid.length; i++) {
      const prev = valid[i-1], curr = valid[i];
      const { ret, method } = this._periodReturn(prev, curr, cashflows);
      returns.push({
        date: curr.date,
        label: new Date(curr.date + 'T00:00:00').toLocaleDateString('en-CA', {month:'short', year:'2-digit'}),
        ret,
        method,
        value: curr.total_cad,
        change: curr.total_cad - prev.total_cad
      });
    }
    return returns;
  },

  volatility(history, cashflows) {
    const rets = this.monthlyReturns(history, cashflows).map(r => r.ret).filter(r => r != null);
    if (rets.length < 3) return null;
    const mean = rets.reduce((a,b) => a+b, 0) / rets.length;
    const variance = rets.reduce((s,r) => s + Math.pow(r - mean, 2), 0) / (rets.length - 1);
    return Math.sqrt(variance * 12);
  },

  // Time-weighted growth-of-$100 index, chain-linking monthly TWR returns.
  // Used for drawdown so deposits/withdrawals can't masquerade as market moves.
  twrIndexSeries(history, cashflows) {
    const valid = history.filter(s => s.total_cad);
    const monthly = this.monthlyReturns(history, cashflows);
    let idx = 100;
    const series = valid.length ? [{ date: valid[0].date, index: 100 }] : [];
    for (const r of monthly) {
      idx *= (1 + (r.ret ?? 0));
      series.push({ date: r.date, index: idx });
    }
    return series;
  },

  maxDrawdown(history, cashflows) {
    const series = this.twrIndexSeries(history, cashflows);
    if (series.length < 2) return null;
    let peak = -Infinity, maxDD = 0;
    for (const s of series) {
      if (s.index > peak) peak = s.index;
      const dd = (s.index - peak) / peak;
      if (dd < maxDD) maxDD = dd;
    }
    return maxDD;
  },

  drawdownSeries(history, cashflows) {
    const series = this.twrIndexSeries(history, cashflows);
    let peak = -Infinity;
    return series.map(s => {
      if (s.index > peak) peak = s.index;
      return { date: s.date, drawdown: (s.index - peak) / peak };
    });
  },

  sharpe(history, cashflows) {
    const rets = this.monthlyReturns(history, cashflows).map(r => r.ret).filter(r => r != null);
    if (rets.length < 3) return null;
    const mean = rets.reduce((a,b) => a+b, 0) / rets.length * 12;
    const vol = this.volatility(history, cashflows);
    return vol ? mean / vol : null;
  },

  winRate(history, cashflows) {
    const rets = this.monthlyReturns(history, cashflows).filter(r => r.ret != null);
    if (!rets.length) return null;
    return rets.filter(r => r.ret > 0).length / rets.length;
  },

  bestMonth(history, cashflows) {
    const rets = this.monthlyReturns(history, cashflows).filter(r => r.ret != null);
    if (!rets.length) return null;
    return rets.reduce((best, r) => r.ret > best.ret ? r : best);
  },

  worstMonth(history, cashflows) {
    const rets = this.monthlyReturns(history, cashflows).filter(r => r.ret != null);
    if (!rets.length) return null;
    return rets.reduce((worst, r) => r.ret < worst.ret ? r : worst);
  },

  heatmapData(history, cashflows) {
    const map = {};
    for (const r of this.monthlyReturns(history, cashflows)) {
      if (r.ret == null) continue;
      const [y, m] = r.date.split('-');
      if (!map[y]) map[y] = {};
      map[y][parseInt(m)] = r.ret;
    }
    return map;
  },

  // Chain-links monthly TWR returns within each calendar year — NOT a raw
  // first-vs-last value comparison, so a deposit in January no longer inflates
  // the whole year's reported return.
  // Calendar-year returns: Dietz from the prior year-end snapshot (or the
  // first snapshot, for the inception year) to the last snapshot of the year.
  // `gain` is the investment gain with contributions removed; `cashflow` is
  // net member contributions that year.
  annualReturns(history, bench) {
    const valid = history.filter(s => s.total_cad && s.date);
    const years = [...new Set(valid.map(s => s.date.slice(0, 4)))].sort();
    return years.map(year => {
      const inYear = valid.filter(s => s.date.startsWith(year));
      const end = inYear[inYear.length - 1];
      const start = this.snapshotAtOrBefore(history, (parseInt(year) - 1) + '-12-31') || inYear[0];
      const dz = start.date === end.date ? null : this.dietz(start, end);
      return {
        year,
        ret: dz ? dz.ret : null,
        gain: dz ? dz.gain : null,
        cashflow: dz ? dz.cashflow : null,
        startVal: start.total_cad,
        endVal: end.total_cad,
        change: end.total_cad - start.total_cad,
        bench: start.date === end.date ? null : this.benchReturn(bench, start.date, end.date),
        partial: !end.date.endsWith('-12-31') || start === inYear[0]
      };
    });
  },

  positionPnL(positions, totalCAD) {
    return positions
      .filter(p => p.shares && p.current_value_cad)
      .map(p => {
        // Cost basis (total_cost/cost_per_share) is stored in the position's
        // NATIVE currency, but current_value_cad is already FX-converted.
        // Convert cost to CAD using the same implied FX rate before diffing,
        // so USD holdings don't subtract a USD cost from a CAD value.
        const fx = (p.currency === 'USD' && p.current_value) ? (p.current_value_cad / p.current_value) : 1;
        const costNative = p.total_cost != null ? p.total_cost : p.shares * (p.cost_per_share || 0);
        const costCAD = costNative * fx;
        return {
          ...p,
          costCAD,
          unrealizedGain: p.current_value_cad - costCAD,
          // % return is currency-invariant (native value vs native cost), so
          // return_inception is already correct as stored — no FX needed here.
          unrealizedPct: p.return_inception,
          weight: totalCAD ? p.current_value_cad / totalCAD : null
        };
      })
      .sort((a, b) => b.current_value_cad - a.current_value_cad);
  },

  // Backfill return_last_month / return_last_year for a position when the
  // stored value is null. This happens for months not covered by the XLSX
  // import that originally populated these fields (notably: every position
  // has been missing return_last_year for months 2026-06 onward). Falls back
  // to a price-only return (current_price vs the same ticker's price ~1mo /
  // ~12mo earlier), since we have per-month price snapshots for every
  // holding. This ignores intra-window dividends, so it's an approximation —
  // callers should flag estimated cells in the UI (see `_estimated` field).
  fillMissingPositionReturns(latestPositions, allPositions, asOfDate) {
    const byTicker = {};
    for (const p of allPositions) {
      (byTicker[p.ticker] ||= []).push(p);
    }
    for (const arr of Object.values(byTicker)) arr.sort((a, b) => a.date.localeCompare(b.date));

    const findPriceMonthsBack = (ticker, months) => {
      const rows = byTicker[ticker];
      if (!rows) return null;
      const target = new Date(asOfDate + 'T00:00:00');
      target.setMonth(target.getMonth() - months);
      // nearest row with date <= target, else nearest overall (handles month-end drift)
      const candidates = rows.filter(r => new Date(r.date + 'T00:00:00') <= target);
      const row = candidates.length ? candidates[candidates.length - 1] : null;
      return row && row.current_price != null ? row : null;
    };

    return latestPositions.map(p => {
      const out = { ...p };
      if (out.return_last_month == null) {
        const prior = findPriceMonthsBack(p.ticker, 1);
        if (prior && prior.current_price) {
          out.return_last_month = (p.current_price - prior.current_price) / prior.current_price;
          out._estimated_last_month = true;
        }
      }
      if (out.return_last_year == null) {
        const prior = findPriceMonthsBack(p.ticker, 12);
        if (prior && prior.current_price) {
          out.return_last_year = (p.current_price - prior.current_price) / prior.current_price;
          out._estimated_last_year = true;
        }
      }
      return out;
    });
  }
};
