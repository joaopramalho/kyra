import assert from "node:assert/strict";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createSiteServer } from "../server.mjs";

let server;
// fetch() cannot set Host, so use a plain request.
const get=(path,{host="leadmycompany.com",method="GET",headers={}}={})=>new Promise((resolve,reject)=>{
  const call=request({port:server.address().port,host:"127.0.0.1",path,method,headers:{host,...headers}},response=>{
    const chunks=[];response.on("data",chunk=>chunks.push(chunk));
    response.on("end",()=>resolve({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)}));
  });
  call.on("error",reject);call.end();
});
before(async()=>{server=await createSiteServer(fileURLToPath(new URL("../dist",import.meta.url)));await new Promise(done=>server.listen(0,"127.0.0.1",done));});
after(()=>server.close());

test("home is indexable on the real domain and carries the security headers",async()=>{
  const home=await get("/");
  assert.equal(home.status,200);assert.equal(home.headers["x-robots-tag"],undefined);
  assert.match(home.headers["content-security-policy"],/script-src 'self'/);
  assert.equal(home.headers["x-content-type-options"],"nosniff");assert.ok(home.headers["strict-transport-security"]);
});
test("other hosts are kept out of search",async()=>{
  assert.match((await get("/",{host:"lmc-site.up.railway.app"})).headers["x-robots-tag"],/noindex/);
});
test("www and slashless paths redirect",async()=>{
  const www=await get("/terms/?a=1",{host:"www.leadmycompany.com"});
  assert.equal(www.status,301);assert.equal(www.headers.location,"https://leadmycompany.com/terms/?a=1");
  const slash=await get("/privacy");assert.equal(slash.status,301);assert.equal(slash.headers.location,"/privacy/");
});
test("unknown, private and traversal paths return the 404 page",async()=>{
  for(const path of ["/pricing/","/_headers","/_redirects","/../server.mjs","/%2e%2e/package.json","/_astro/missing.js"]){
    const missing=await get(path);
    assert.equal(missing.status,404,path);assert.match(missing.body.toString(),/Page not found/);assert.equal(missing.headers["cache-control"],"no-store");
  }
});
test("the example call answers byte ranges too",async()=>{
  const part=await get("/audio/example-call.mp3",{headers:{range:"bytes=0-99"}});
  assert.equal(part.status,206);assert.equal(part.headers["content-type"],"audio/mpeg");assert.equal(part.body.length,100);
});

test("the film answers byte ranges, which Safari needs",async()=>{
  const path="/film/lmc-film-tall.mp4",full=await get(path);
  assert.equal(full.status,200);assert.equal(full.headers["content-type"],"video/mp4");
  const part=await get(path,{headers:{range:"bytes=0-1"}});
  assert.equal(part.status,206);assert.equal(part.body.length,2);assert.equal(part.headers["content-range"],`bytes 0-1/${full.body.length}`);
  const tail=await get(path,{headers:{range:"bytes=-5"}});assert.ok(tail.body.equals(full.body.subarray(-5)));
  assert.equal((await get(path,{headers:{range:`bytes=${full.body.length}-`}})).status,416);
});
test("bundled files are cached for good, compressed, and HEAD has no body",async()=>{
  const script=(await get("/")).body.toString().match(/\/_astro\/[^"]+\.js/)[0];
  const file=await get(script,{headers:{"accept-encoding":"gzip, br"}});
  assert.match(file.headers["cache-control"],/immutable/);assert.equal(file.headers["content-encoding"],"br");
  const head=await get("/",{method:"HEAD"});assert.equal(head.status,200);assert.equal(head.body.length,0);
  assert.equal((await get("/",{method:"POST"})).status,405);assert.equal((await get("/health")).body.toString(),"ok");
});
