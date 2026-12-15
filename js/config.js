// config.js — runtime configuration
// API keys stored in localStorage only, never committed

const CONFIG = {
  github: {
    owner: 'elmalehanthony',
    repo: 'medusa-capital-dashboard',
    branch: 'main',
    dataPath: 'data/portfolio.json'
  },
  claude: {
    model: 'claude-sonnet-4-6',
    maxTokens: 4000
  },
  account: {
    number: '230-32415',
    name: 'Medusa Capital',
    inception: '2020-03-17'
  }
};

const Keys = {
  getAnthropic: () => localStorage.getItem('mc_anthropic_key') || '',
  setAnthropic: (k) => localStorage.setItem('mc_anthropic_key', k),
  getGithub: () => localStorage.getItem('mc_github_token') || '',
  setGithub: (k) => localStorage.setItem('mc_github_token', k),
  clear: () => {
    localStorage.removeItem('mc_anthropic_key');
    localStorage.removeItem('mc_github_token');
  }
};

// Thomas's sector taxonomy (12 buckets incl. Cash). Per-ticker overrides win;
// otherwise GICS-style names coming from new statement uploads are folded in.
const SECTORS = ['Oil & Gas','Basic Materials','Industrials','Consumer Goods','Health Care','Consumer Services','Telecommunications','Utilities','Financials','Technology','ETF','Cash'];
const SECTOR_BY_TICKER = {"AAPL": "Technology", "ALIZY": "Financials", "AQN": "Utilities", "ATD": "Consumer Services", "BABA": "Technology", "BAM": "Financials", "BN": "Financials", "BOS": "Industrials", "BRKB": "Financials", "BTB.UN": "Financials", "CAE": "Industrials", "CASH": "ETF", "CAT": "Industrials", "CE": "Basic Materials", "CRM": "Technology", "CSIQ": "Oil & Gas", "DIS": "Telecommunications", "DOL": "Consumer Services", "EXE": "Utilities", "FTS": "Utilities", "GD": "Industrials", "GOOG": "Technology", "GS": "Financials", "HON": "Consumer Goods", "HONA": "Industrials", "INTC": "Technology", "INTU": "Technology", "ITW": "Consumer Goods", "KXS": "Technology", "LAC": "Basic Materials", "LAR": "Basic Materials", "LEV": "Consumer Goods", "LLY": "Health Care", "MELI": "Technology", "MTDR": "Oil & Gas", "NVDA": "Technology", "NVO": "Health Care", "PETS": "Consumer Goods", "SBGSY": "Industrials", "SNA": "Consumer Goods", "SOLS": "Consumer Goods", "SPOT": "Technology", "SWP": "Consumer Goods", "TD": "Financials", "TDOC": "Technology", "TIH": "Industrials", "TMUS": "Telecommunications", "TSM": "Technology", "UBER": "Technology", "UNH": "Health Care", "V": "Financials", "VZ": "Telecommunications", "WM": "Industrials", "XSTB": "ETF"};
const SECTOR_ALIASES = {
  'Energy':'Oil & Gas','Materials':'Basic Materials','Consumer Staples':'Consumer Goods',
  'Consumer Discretionary':'Consumer Services','Communication Services':'Telecommunications',
  'Communications':'Telecommunications','Real Estate':'Financials','Healthcare':'Health Care',
  'Information Technology':'Technology'
};
function normalizeSector(ticker, sector){
  if (SECTOR_BY_TICKER[ticker]) return SECTOR_BY_TICKER[ticker];
  if (sector && SECTORS.includes(sector)) return sector;
  return SECTOR_ALIASES[sector] || sector || 'Other';
}

// Yahoo Finance quote link for a holding (Steffie / Chuck: click a stock to see it online)
const YAHOO_SYMBOL = { 'BRKB':'BRK-B', 'BTB.UN':'BTB-UN.TO', 'CASH':'CASH.TO' };
function yahooUrl(ticker, currency){
  const sym = YAHOO_SYMBOL[ticker] || (currency === 'CAD' ? ticker.replace('.', '-') + '.TO' : ticker);
  return 'https://finance.yahoo.com/quote/' + encodeURIComponent(sym);
}
function tickerLink(p, inner){
  return `<a href="${yahooUrl(p.ticker, p.currency)}" target="_blank" rel="noopener" title="Open ${p.ticker} on Yahoo Finance" style="text-decoration:none;color:inherit">${inner}</a>`;
}
