// On a phone each Insights card is one line with its answer on it, and a tap
// opens the card (styles/app.css, "One line on a phone"). Wider screens show
// every card open and never see the line. What is open is kept here because
// Insights is drawn again on every sync.
var _foldsOpen = {};

function foldHTML(key, title, body, summary) {
  var open = !!_foldsOpen[key];
  return '<section class="fold' + (open ? ' is-open' : '') + '" id="fold-' + key + '">'
    + '<button type="button" class="fold-head" aria-expanded="' + open + '" aria-controls="fold-body-' + key + '" onclick="toggleFold(' + jsq(key) + ')">'
    +   '<span class="fold-copy"><span class="fold-title">' + esc(title) + '</span><span class="fold-sum">' + esc(summary || '') + '</span></span>'
    +   icon('chevron-down')
    + '</button>'
    + '<div class="fold-body" id="fold-body-' + key + '">' + body + '</div>'
    + '</section>';
}

// The cards that load later write their own line. null: nothing to show.
function setFoldSummary(key, text) {
  var fold = document.getElementById('fold-' + key);
  if (!fold) return;
  fold.hidden = text === null;
  fold.querySelector('.fold-sum').textContent = text || '';
}

function setFoldOpen(key, open) {
  _foldsOpen[key] = open;
  var fold = document.getElementById('fold-' + key);
  if (!fold) return;
  fold.classList.toggle('is-open', open);
  fold.querySelector('.fold-head').setAttribute('aria-expanded', String(open));
}

function toggleFold(key) {
  setFoldOpen(key, !_foldsOpen[key]);
}
