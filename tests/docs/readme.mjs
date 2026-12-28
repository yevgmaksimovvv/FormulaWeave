import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const readme = await readFile('README.md','utf8');
const links = [...readme.matchAll(/(!?)\[([^\]\n]+)\]\(([^)\n]+)\)/g)];
assert.ok(links.length >= 12);
assert.doesNotMatch(readme, /(?:[A-Z]:[\\/]|file:\/|\/releases\/download\/|github\.io\/)/i);
for (const [,image,caption,href] of links) {
  const [file,anchor] = href.split('#');
  assert.match(file, /^docs\/(?:[a-z0-9-]+\.md|images\/[a-z0-9-]+\.png)$/);
  const bytes = await readFile(file);
  if (image) {
    assert.ok(caption.includes('знаменателе'));
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.ok(bytes.readUInt32BE(16)>=960 && bytes.readUInt32BE(20)>=480);
  }
  if (anchor) {
    const headers = [...bytes.toString().matchAll(/^#{1,6} (.+)$/gm)].map(([,h]) =>
      h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu,'').replace(/ /g,'-'));
    assert.ok(headers.includes(anchor),href);
  }
}
console.log('README checked',links.length,'links and images');

const guide = await readFile('docs/guide.md','utf8');
const steps = [...guide.matchAll(/(!?)\[([^\]\n]+)\]\(([^)\n]+)\)/g)];
assert.equal(steps.filter(([_,image])=>image).length,7);
for (const [,image,caption,href] of steps) {
  const [file,anchor] = href.split('#');
  assert.match(file, /^(?:[a-z0-9-]+\.md|images\/[a-z0-9-]+\.png|\.\.\/tests\/docs\/guide\.mjs)?$/);
  const bytes = await readFile('docs/'+(file||'guide.md'));
  if (image) {
    assert.ok(caption.length>24);
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  }
  if (anchor) {
    const headers=[...bytes.toString().matchAll(/^#{1,6} (.+)$/gm)].map(([,h])=>
      h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu,'').replace(/ /g,'-'));
    assert.ok(headers.includes(anchor),href);
  }
}
console.log('Guide navigation and seven captions OK');

if (process.argv.includes('--public')) {
  const revision = process.env.README_REVISION;
  assert.ok(revision === 'main' || /^[0-9a-f]{40}$/.test(revision));
  const repo = 'https://github.com/yevgmaksimovvv/FormulaWeave';
  const address = revision === 'main' ? repo : repo + '/tree/' + revision;
  const browser = await chromium.launch({headless:true,args:['--disable-background-networking']});
  try {
    for (const withImage of [true,false]) {
      const session = await browser.newContext({
        javaScriptEnabled:false,serviceWorkers:'block',permissions:[],viewport:{width:360,height:800},
      });
      const page = await session.newPage();
      await page.route('**/*',route=>{
        const req = route.request(), url = new URL(req.url());
        if (req.method() !== 'GET' || url.protocol !== 'https:') return route.abort();
        if (req.url() === address ||
            url.host === 'github.githubassets.com' && ['stylesheet','font'].includes(req.resourceType()) ||
            withImage && ['github.com','raw.githubusercontent.com'].includes(url.host) &&
            req.resourceType() === 'image' && url.pathname.endsWith('/docs/images/editor.png')) return route.continue();
        return route.abort();
      });
      assert.equal((await page.goto(address,{waitUntil:'load'})).status(),200);
      const article = page.locator('article.markdown-body').filter({hasText:'Первая правка'}).first();
      await article.waitFor({timeout:15000});
      const text = await article.innerText();
      for (const s of ['Попробовать в браузере','Установить для Word','sqrt(x+1)/(y-2)','y−5','Google Документы','LaTeX']) {
        assert.ok(text.includes(s),s);
      }
      const result = await article.evaluate(node => {
        const image = node.querySelector('img[alt*="знаменателе"]');
        return {width:node.clientWidth, overflow:node.scrollWidth-node.clientWidth, image:image?.naturalWidth};
      });
      console.log('Anonymous GitHub README at 360',revision,withImage,result);
      assert.ok(result.width>0 && result.width<=360 && result.overflow<=1);
      if (withImage) assert.ok(result.image>=960);
      else assert.equal(result.image,0);
      await session.close();
    }
  } finally { await browser.close(); }
}
