// Lumen's page. It reads window.RADAR, written beside this folder by main.ts, and
// checks every implied value by calling the same functions as the board.
(function () {
  'use strict';

  var M = window.RadarModel;
  var DATA = window.RADAR;
  var app = document.getElementById('app');
  var state = { q: '', sort: 'implied', dir: -1 };

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), value);
        else if (value !== null && value !== undefined) node.setAttribute(key, String(value));
      });
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (c) { append(node, c); });
      return;
    }
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var sign = n < 0 ? '-' : '';
    var v = Math.abs(n);
    if (v >= 1e9) return sign + '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return sign + '$' + (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return sign + '$' + (v / 1e3).toFixed(1) + 'K';
    return sign + '$' + String(Math.round(v));
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var body = Math.abs(n).toFixed(1) + '%';
    if (n > 0) return '+' + body;
    if (n < 0) return '-' + body;
    return '0.0%';
  }

  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return String(days) + 'd';
  }

  function fmtMult(n) {
    if (!isFinite(n)) return 'n/a';
    return n.toFixed(3) + '×';
  }

  function catName(row) {
    return row.category || 'Uncategorized';
  }

  function route() {
    var raw = (location.hash || '').replace(/^#/, '');
    var out = { view: 'board', cat: 'all', growth: 'any', band: 'all', slug: '' };
    if (raw.indexOf('detail/') === 0) {
      out.view = 'detail';
      out.slug = decodeURIComponent(raw.slice(7));
      return out;
    }
    if (raw === 'market') {
      out.view = 'market';
      return out;
    }
    var parts = raw.split('/').filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] === 'cat' && parts[i + 1]) out.cat = decodeURIComponent(parts[++i]);
      else if (parts[i] === 'growth' && parts[i + 1]) out.growth = parts[++i];
      else if (parts[i] === 'band' && parts[i + 1]) out.band = parts[++i];
    }
    return out;
  }

  function writeRoute(next) {
    var hash = 'launches';
    if (next.view === 'market') hash = 'market';
    else if (next.view === 'detail') hash = 'detail/' + encodeURIComponent(next.slug);
    else {
      if (next.band && next.band !== 'all') hash += '/band/' + next.band;
      if (next.growth && next.growth !== 'any') hash += '/growth/' + next.growth;
      if (next.cat && next.cat !== 'all') hash += '/cat/' + encodeURIComponent(next.cat);
    }
    if (location.hash.replace(/^#/, '') !== hash) location.hash = hash;
    else render();
  }

  function curve() {
    return { a: DATA.model.a, b: DATA.model.b, n: DATA.model.fit_n };
  }

  function quoteRow(row) {
    return M.impliedValue({
      category: row.category,
      tvl_usd: row.tvl_usd,
      change_7d: row.change_7d,
      age_days: row.age_days,
      chains: row.chains
    }, curve(), DATA.categories);
  }

  function mismatches() {
    var bad = 0;
    for (var i = 0; i < DATA.rows.length; i++) {
      if (quoteRow(DATA.rows[i]).implied_value_usd !== DATA.rows[i].implied_value_usd) bad += 1;
    }
    var fit = M.fitSizeCurve(DATA.points);
    if (fit.a !== DATA.model.a || fit.b !== DATA.model.b) bad += 1;
    return bad;
  }

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (row) { seen[catName(row)] = true; });
    return Object.keys(seen).sort();
  }

  function filtered(r) {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (row) {
      if (r.band === 'floor' && !row.on_watchlist) return false;
      if (r.band === 'early' && row.on_watchlist) return false;
      if (r.growth === 'up' && !(row.change_7d > 0)) return false;
      if (r.growth === 'down' && !(row.change_7d < 0)) return false;
      if (r.cat !== 'all' && catName(row) !== r.cat) return false;
      if (!q) return true;
      var hay = (row.name + ' ' + row.slug + ' ' + catName(row) + ' ' + row.chains.join(' ')).toLowerCase();
      return hay.indexOf(q) >= 0;
    }).sort(function (a, b) {
      var d = state.dir;
      if (state.sort === 'name') return a.name < b.name ? -d : a.name > b.name ? d : 0;
      if (state.sort === 'tvl') return (a.tvl_usd - b.tvl_usd) * d;
      if (state.sort === 'change') return ((a.change_7d || 0) - (b.change_7d || 0)) * d;
      if (state.sort === 'age') return ((a.age_days || 0) - (b.age_days || 0)) * d;
      return (a.implied_value_usd - b.implied_value_usd) * d || (a.slug < b.slug ? -1 : 1);
    });
  }

  function header(r) {
    var top = DATA.rows[0];
    return el('header', { class: 'top' },
      el('div', null,
        el('div', { class: 'mark', text: 'Lumen' }),
        el('h1', { text: r.view === 'market' ? 'Tokens that already trade' : r.view === 'detail' ? 'Protocol' : 'Launch board' }),
        el('p', { class: 'lede', text: r.view === 'market'
          ? 'These tokens already have a market cap. They are kept off the launch board. The size curve was fitted to live tokens like them.'
          : 'Pre-token protocols, ranked by what a token would be worth if this record stayed as it is. The figure is the model’s claim, not a price and not a promise that a token is issued.' })
      ),
      el('div', { class: 'asof' },
        el('strong', { text: DATA.as_of }),
        document.createTextNode(DATA.model.version + ' · ' + DATA.model.fit_n + ' live comps')
      )
    );
  }

  function stats() {
    var top = DATA.rows[0];
    return el('section', { class: 'stats' },
      stat('Rank 1 implied', fmtUsd(top ? top.implied_value_usd : 0), true),
      stat('Board rows', String(DATA.board_size), false),
      stat('Watchlist covered', DATA.watchlist_size + '/' + DATA.watchlist_size, false),
      stat('Live tokens kept off', String(DATA.live_off), false)
    );
  }

  function stat(label, value, copper) {
    return el('div', { class: 'stat' },
      el('span', { text: label }),
      copper ? el('strong', null, el('em', { text: value })) : el('strong', { text: value })
    );
  }

  function formulaBar() {
    var m = DATA.model;
    var text = 'implied = TVL × exp(' + m.a.toFixed(4) + ' + ' + m.b.toFixed(4) + '·ln TVL) × category residual × growth × tenure × reach';
    return el('div', { class: 'formula' }, el('b', { text: 'lumen-2' }), document.createTextNode(text));
  }

  function chip(label, pressed, onpress) {
    return el('button', { class: 'chip', type: 'button', 'aria-pressed': pressed ? 'true' : 'false', onclick: onpress, text: label });
  }

  function toolbar(r, shown) {
    var cats = categories();
    var select = el('select', { id: 'cat', 'aria-label': 'Category', onchange: function (ev) {
      writeRoute(Object.assign({}, r, { view: 'board', cat: ev.target.value }));
    } }, el('option', { value: 'all', text: 'All categories' }));
    cats.forEach(function (name) {
      var opt = el('option', { value: name, text: name });
      if (name === r.cat) opt.selected = true;
      select.appendChild(opt);
    });
    return el('div', { class: 'bar' },
      el('div', { class: 'chips' },
        el('button', { class: 'viewtab', type: 'button', 'aria-pressed': r.view !== 'market' ? 'true' : 'false', onclick: function () { writeRoute(Object.assign({}, r, { view: 'board' })); }, text: 'Launches' }),
        el('button', { class: 'viewtab', type: 'button', 'aria-pressed': r.view === 'market' ? 'true' : 'false', onclick: function () { writeRoute({ view: 'market' }); }, text: 'Already trading' })
      ),
      el('label', { class: 'field' }, 'Search',
        el('input', { id: 'q', type: 'search', value: state.q, placeholder: 'Name, chain, category', oninput: function (ev) {
          state.q = ev.target.value;
          render();
        } })
      ),
      el('div', { class: 'chips' },
        chip('All sizes', r.band === 'all', function () { writeRoute(Object.assign({}, r, { view: 'board', band: 'all' })); }),
        chip('Watchlist', r.band === 'floor', function () { writeRoute(Object.assign({}, r, { view: 'board', band: 'floor' })); }),
        chip('Below floor', r.band === 'early', function () { writeRoute(Object.assign({}, r, { view: 'board', band: 'early' })); })
      ),
      el('div', { class: 'chips' },
        chip('Any 7d', r.growth === 'any', function () { writeRoute(Object.assign({}, r, { view: 'board', growth: 'any' })); }),
        chip('7d up', r.growth === 'up', function () { writeRoute(Object.assign({}, r, { view: 'board', growth: 'up' })); }),
        chip('7d down', r.growth === 'down', function () { writeRoute(Object.assign({}, r, { view: 'board', growth: 'down' })); })
      ),
      select,
      el('div', { class: 'count', text: shown + ' shown' })
    );
  }

  function sortBtn(key, label) {
    var pressed = state.sort === key;
    return el('button', { type: 'button', 'aria-pressed': pressed ? 'true' : 'false', onclick: function () {
      if (state.sort === key) state.dir = -state.dir;
      else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
      render();
    }, text: label + (pressed ? (state.dir < 0 ? ' ↓' : ' ↑') : '') });
  }

  function pctCell(n) {
    var cls = n > 0 ? 'num up' : n < 0 ? 'num down' : 'num';
    return el('td', { class: cls, text: fmtPct(n) });
  }

  function boardTable(rows) {
    var head = el('tr', null,
      el('th', { text: 'Rank' }),
      el('th', null, sortBtn('name', 'Protocol')),
      el('th', { text: 'Category' }),
      el('th', { class: 'num' }, sortBtn('tvl', 'TVL')),
      el('th', { class: 'num' }, sortBtn('change', '7d')),
      el('th', { class: 'num' }, sortBtn('age', 'Age')),
      el('th', { class: 'num' }, sortBtn('implied', 'Implied'))
    );
    var body = rows.map(function (row) {
      return el('tr', { class: 'data', 'aria-selected': 'false', onclick: function () {
        writeRoute({ view: 'detail', slug: row.slug });
      } },
        el('td', { class: 'rank', text: String(row.rank) }),
        el('td', null,
          el('div', { class: 'name', text: row.name }),
          el('div', { class: 'sub' },
            document.createTextNode(row.chains.slice(0, 3).join(', ') + (row.chains.length > 3 ? ' +' + (row.chains.length - 3) : '')),
            row.on_watchlist ? el('span', { class: 'floor-tag', text: 'FLOOR' }) : null
          )
        ),
        el('td', { text: catName(row) }),
        el('td', { class: 'num', text: fmtUsd(row.tvl_usd) }),
        pctCell(row.change_7d),
        el('td', { class: 'num', text: fmtAge(row.age_days) }),
        el('td', { class: 'num', text: fmtUsd(row.implied_value_usd) })
      );
    });
    return el('div', { class: 'tablewrap' },
      rows.length === 0
        ? el('p', { class: 'empty', text: 'No protocol matches this filter. Clear it to see the full board.' })
        : el('table', null, el('thead', null, head), el('tbody', null, body))
    );
  }

  function marketTable() {
    var head = el('tr', null,
      el('th', { text: 'Token' }),
      el('th', { text: 'Category' }),
      el('th', { class: 'num', text: 'TVL' }),
      el('th', { class: 'num', text: 'Market cap' }),
      el('th', { class: 'num', text: 'Curve implied' }),
      el('th', { class: 'num', text: 'Cap / curve' })
    );
    var body = DATA.live.map(function (row) {
      var gap = row.curve_implied_usd > 0 ? row.mcap_usd / row.curve_implied_usd : null;
      return el('tr', null,
        el('td', null,
          el('div', { class: 'name', text: row.name }),
          el('div', { class: 'sub', text: row.symbol || row.slug })
        ),
        el('td', { text: row.category || 'Uncategorized' }),
        el('td', { class: 'num', text: fmtUsd(row.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(row.mcap_usd) }),
        el('td', { class: 'num', text: fmtUsd(row.curve_implied_usd) }),
        el('td', { class: 'num', text: gap === null ? 'n/a' : gap.toFixed(2) + '×' })
      );
    });
    return el('div', { class: 'tablewrap' }, el('table', null, el('thead', null, head), el('tbody', null, body)));
  }

  function splitStep(text) {
    var at = text.lastIndexOf(' Cost: ');
    if (at < 0) return { body: text, meta: '' };
    var rest = text.slice(at + 7);
    var timeAt = rest.lastIndexOf(' Time: ');
    if (timeAt < 0) return { body: text.slice(0, at), meta: rest };
    return {
      body: text.slice(0, at),
      meta: rest.slice(0, timeAt).replace(/\.$/, '') + ' · ' + rest.slice(timeAt + 7).replace(/\.$/, '')
    };
  }

  function detail(slug) {
    var row = null;
    for (var i = 0; i < DATA.rows.length; i++) if (DATA.rows[i].slug === slug) row = DATA.rows[i];
    if (!row) {
      return el('div', { class: 'detail' },
        el('button', { class: 'back', type: 'button', onclick: function () { writeRoute({ view: 'board', cat: 'all', growth: 'any', band: 'all' }); }, text: '← Back to the board' }),
        el('p', { class: 'empty', text: 'That protocol is not on this board.' })
      );
    }
    var quote = quoteRow(row);
    var steps = M.farmPlan(row);
    var comps = row.category_comps > 0
      ? row.category_comps + ' live comps, residual ' + fmtMult(row.category_factor)
      : 'fewer than 4 live comps, residual 1.000×';
    return el('div', { class: 'detail' },
      el('button', { class: 'back', type: 'button', onclick: function () { writeRoute({ view: 'board', cat: 'all', growth: 'any', band: 'all' }); }, text: '← Back to the board' }),
      el('div', { class: 'split' },
        el('div', null,
          el('div', { class: 'kicker', text: 'Rank ' + row.rank + ' · ' + catName(row) + (row.on_watchlist ? ' · watchlist' : ' · below the floor') }),
          el('h2', { text: row.name }),
          el('p', { class: 'implied', text: fmtUsd(row.implied_value_usd) }),
          el('p', { class: 'eq', text: 'No token recorded. ' + (row.chains.join(', ') || 'No chain listed') + '. Tracked ' + fmtAge(row.age_days) + '.' }),
          el('p', { class: 'eq', text: fmtUsd(row.tvl_usd) + ' TVL × ' + fmtMult(quote.size_multiple) + ' size × ' + fmtMult(quote.category_factor) + ' category × ' + fmtMult(quote.growth_multiplier) + ' growth × ' + fmtMult(quote.tenure_multiplier) + ' tenure × ' + fmtMult(quote.reach_multiplier) + ' reach' }),
          el('div', { class: 'tiles' },
            tile('TVL', fmtUsd(row.tvl_usd)),
            tile('7-day TVL', fmtPct(row.change_7d)),
            tile('Age', fmtAge(row.age_days)),
            tile('Size multiple', fmtMult(row.size_multiple)),
            tile('Category', comps),
            tile('Reach', row.chains.length + ' chains')
          )
        ),
        el('div', null,
          el('div', { class: 'kicker', text: 'Farm plan' }),
          el('ol', { class: 'steps' }, steps.map(function (step, index) {
            var parts = splitStep(step);
            return el('li', null,
              el('div', { class: 'n', text: String(index + 1) }),
              el('div', null,
                el('p', { text: parts.body }),
                el('div', { class: 'meta', text: parts.meta })
              )
            );
          }))
        )
      )
    );
  }

  function tile(label, value) {
    return el('div', { class: 'tile' }, el('span', { text: label }), el('strong', { text: value }));
  }

  function render() {
    if (!DATA || !M) {
      app.textContent = 'Run main.ts so data.js sits beside this page.';
      return;
    }
    var focus = document.activeElement && document.activeElement.id === 'q';
    var caret = focus ? document.activeElement.selectionStart : null;
    var r = route();
    var rows = r.view === 'board' ? filtered(r) : [];
    var bad = mismatches();
    app.textContent = '';
    append(app, header(r));
    if (bad > 0) append(app, el('div', { class: 'warn', text: bad + ' rows do not recompute. The board and the page disagree.' }));
    append(app, stats());
    append(app, formulaBar());
    append(app, toolbar(r, r.view === 'market' ? DATA.live.length : r.view === 'detail' ? 1 : rows.length));
    if (r.view === 'market') append(app, marketTable());
    else if (r.view === 'detail') append(app, detail(r.slug));
    else append(app, boardTable(rows));
    if (focus) {
      var box = document.getElementById('q');
      if (box) {
        box.focus();
        if (caret !== null) box.setSelectionRange(caret, caret);
      }
    }
  }

  window.addEventListener('hashchange', render);
  render();
})();
