const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const html = read('index.html');
const page = id => html.split('id="page-' + id + '"')[1].split('<div class="page"')[0];

test('import, settings, library management and publishing have distinct homes',()=>{
  assert.match(page('upload'),/id="upload-queue-list"/);
  assert.doesNotMatch(page('upload'),/ai-worker-card|vault-backup-panel/);
  assert.match(page('settings'),/id="ai-worker-card"[\s\S]*id="vault-backup-panel"/);
  assert.match(page('manage'),/openBulkEditor[\s\S]*openBin[\s\S]*library-health[\s\S]*manage-tidy/);
  assert.match(page('insights'),/section-publishing[\s\S]*publishing-panel/);
  assert.match(page('create'),/section-projects[\s\S]*project-workspace/);
  assert.equal((html.match(/class="mobile-tab(?: active)?"/g)||[]).length,5);
  for(const match of html.matchAll(/data-section="(\w+)"/g)) {
    assert.equal(html.split('id="section-'+match[1]+'"').length,2);
  }
});

function app() {
  const nodes={}, calls=[], noop=()=>{};
  function node(id) {
    const classes=new Set();
    return nodes[id]={id, attrs:{}, classes, scrollTo:noop, scrollIntoView:noop,
      classList:{toggle:(key,on)=>on?classes.add(key):classes.delete(key),
        add:key=>classes.add(key),remove:key=>classes.delete(key)},
      setAttribute(key,value){this.attrs[key]=value;},
      removeAttribute(key){delete this.attrs[key];},
      focus(){calls.push('focus:'+id);},
      select(){calls.push('select:'+id);}
    };
  }
  for(const [,id] of html.matchAll(/ id="([\w-]+)"/g)) node(id);
  const select=selector=>{
    const match=selector.match(/^#page-(\w+) \[data-section\]$/);
    if (match) return [...page(match[1]).matchAll(/data-section="(\w+)"/g)].map(([,name])=>{
      const btn=nodes['tab-'+name]||node('tab-'+name);
      btn.dataset={section:name};
      return btn;
    });
    const prefix={'.page':'page-','.group-tab':'gtab-','.mobile-tab':'mob-','.vault-tools button':'quick-'}[selector];
    return Object.values(nodes).filter(el=>prefix && el.id.startsWith(prefix));
  };
  const v={calls,nodes,document:{body:node('body'),getElementById:id=>nodes[id],querySelectorAll:select,querySelector:()=>null},
    _currentTrack:null,scrollTo:noop};
  v.window=v;
  for(const name of ['renderTracks','renderTrackList','renderLibraryManage','renderProjects','renderCreate',
    'renderInsights','renderPublishingPage','renderPendingPreview','updateAIConfigStatus','renderBackupPanel']) {
    v[name]=()=>calls.push(name);
  }
  vm.runInNewContext(read('js/features/routes.js'),v);
  return v;
}

test('secondary views activate the right parent and leave hidden forms intact',()=>{
  const v=app();
  v.nodes['ai-endpoint'].value='sample';
  for(const [view,parent] of [['projects','create'],['publishing','insights'],['backup','settings']]) {
    v.switchView(view);
    assert.ok(v.nodes['page-'+parent].classes.has('active'));
    assert.equal(v.nodes['section-'+parent].hidden,true);
    assert.equal(v.nodes['section-'+view].hidden,false);
    assert.equal(v.nodes['tab-'+view].attrs['aria-pressed'],'true');
    if(parent==='settings') assert.ok(v.nodes['quick-settings'].classes.has('active'));
    else assert.ok(v.nodes['mob-'+parent].classes.has('active'));
    v.switchView(parent);
    assert.equal(v.nodes['section-'+view].hidden,true);
    assert.equal(v.nodes['section-'+parent].hidden,false);
  }
  assert.equal(v.nodes['ai-endpoint'].value,'sample');
  assert.deepEqual(v.calls,['renderProjects','renderCreate','renderPublishingPage','renderInsights','renderBackupPanel','updateAIConfigStatus']);
});

test('quick search focuses immediately, preserves the query through Manage and returns to the originating section',()=>{
  const v=app();
  v.switchView('projects');
  v.openLibrarySearch();
  assert.deepEqual(v.calls.slice(-3),['renderTrackList','focus:search-input','select:search-input']);
  assert.equal(v.nodes['search-done'].hidden,false);
  v.nodes['search-input'].value='neon';
  v.openLibraryManage();
  assert.ok(v.nodes['page-manage'].classes.has('active'));
  assert.ok(v.nodes['mob-library'].classes.has('active'));
  v.closeLibraryManage();
  assert.equal(v._activeView,'search');
  assert.equal(v.nodes['search-input'].value,'neon');
  v.openLibrarySearch();
  v.closeLibrarySearch();
  assert.equal(v._activeView,'projects');
  v.switchView('library');
  assert.equal(v.nodes['search-done'].hidden,true);
  assert.equal(v.nodes['page-library'].classes.has('searching'),false);
});

test('public shares never open private search, and Import renders only the upload preview',()=>{
  const v=app();
  v.switchView('upload');
  v._routeState.mode='track';
  v.openLibrarySearch();
  assert.equal(v._activeView,'upload');
  assert.deepEqual(v.calls,['renderPendingPreview']);
});
