/**
 * Duostories Service Worker
 *
 * Cache strategies (no Workbox dependency):
 *   - CacheFirst:          serve from cache if available; never re-fetch.
 *   - NetworkFirst:        try network, fall back to cache on failure.
 *   - StaleWhileRevalidate:serve from cache immediately, re-fetch in
 *                           background on every access.
 *   - NavigateCacheFirst:  for navigation requests – serve cached page first
 *                           (app shell or full HTML), then try network to
 *                           update the cache. Falls back to offline page only
 *                           when no cache entry exists.
 *
 * Route map:
 *   /                            → NetworkFirst (start-url)
 *   /_next/static/*              → CacheFirst    (next-static)
 *   /story/[story_id]            → NavigateCacheFirst (story-pages)
 *   /downloads                   → NavigateCacheFirst (navigation-pages)
 *   /[course_id]                 → NavigateCacheFirst (course-pages)
 *   *.vercel-storage.com/*       → StaleWhileRevalidate (audio)
 *   stories-cdn.duolingo.com/*   → StaleWhileRevalidate (illustrations)
 *   everything else              → network-only (default)
 */

// ── Lifecycle ───────────────────────────────────────────────────────────

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(clients.claim());
});

// ── Cache names ─────────────────────────────────────────────────────────

const CACHE_NAMES = {
  startUrl: "start-url",
  nextStatic: "next-static",
  storyPages: "story-pages",
  coursePages: "course-pages",
  navigatePages: "navigation-pages",
  audio: "audio",
  illustrations: "illustrations",
};

// ── Fetch dispatcher ────────────────────────────────────────────────────

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const { host, pathname } = url;

  // Skip localhost/127.0.0.1 entirely during development — the SW is designed
  // for production (duostories.org). Intercepting dev server requests causes
  // needless noise in the console when the dev server is unavailable.
  if (host === "localhost" || host === "127.0.0.1") {
    return;
  }

  // Skip Next.js RSC data requests (client navigations) — these are RSC
  // payloads, not full HTML pages, and must not be cached as pages.
  // In offline mode the server-rendered HTML already contains the full page
  // content; the failed RSC fetch means dynamic components fall back to
  // their initial state (Convex live queries become undefined which is
  // handled gracefully by client components).
  if (url.searchParams.has("_rsc")) {
    return;
  }

  // Start URL: NetworkFirst
  if (pathname === "/" || pathname === "") {
    return event.respondWith(networkFirst(event, CACHE_NAMES.startUrl));
  }

  // Next.js static assets: CacheFirst (hash-versioned)
  if (pathname.startsWith("/_next/static/")) {
    return event.respondWith(cacheFirst(event, CACHE_NAMES.nextStatic));
  }

  // Story pages: for navigation, try cache first before falling back
  if (pathname.startsWith("/story/")) {
    if (request.mode === "navigate") {
      return event.respondWith(navigateCacheFirst(event, CACHE_NAMES.storyPages));
    }
    return event.respondWith(networkFirst(event, CACHE_NAMES.storyPages));
  }

  // Downloads page: navigate requests use NavigateCacheFirst, non-navigate
  // subrequests use NetworkFirst so offline navigation to /downloads serves
  // from cache without raw network failures.
  if (pathname.startsWith("/downloads")) {
    if (request.mode === "navigate") {
      return event.respondWith(navigateCacheFirst(event, CACHE_NAMES.navigatePages));
    }
    return event.respondWith(networkFirst(event, CACHE_NAMES.navigatePages));
  }

  // Course pages: cache navigation requests via NavigateCacheFirst, and
  // non-navigate subrequests (JS fetches, initial-load RSC payloads) via
  // NetworkFirst so they don't cause raw network failures in offline mode.
  // The page's own cached HTML is returned by the navigate handler; subrequest
  // failures map to the same fallback. Match /es-en, /es-en/ and /es-en?foo.
  if (/^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname)) {
    if (request.mode === "navigate") {
      return event.respondWith(navigateCacheFirst(event, CACHE_NAMES.coursePages));
    }
    return event.respondWith(networkFirst(event, CACHE_NAMES.coursePages));
  }

  if (host.endsWith(".vercel-storage.com")) {
    return event.respondWith(staleWhileRevalidate(event, CACHE_NAMES.audio));
  }

  if (host === "stories-cdn.duolingo.com") {
    return event.respondWith(staleWhileRevalidate(event, CACHE_NAMES.illustrations));
  }

  // Everything else → network-only (no respondWith)
});

// ── Cache helpers ───────────────────────────────────────────────────────

/**
 * Retrieve a cached response. Returns `undefined` on miss or error.
 */
async function fromCache(url, cacheName) {
  try {
    const cache = await caches.open(cacheName);
    return await cache.match(url);
  } catch {
    return undefined;
  }
}

/**
 * Store a response in the given cache. The response must already be cloned
 * (or be a fresh Response object that hasn't been returned to the browser).
 * Errors are silently swallowed.
 */
function storeInCache(event, url, responseClone, cacheName) {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.put(url, responseClone))
      .catch((error) => {
        console.error("[Service Worker] Cache error:", cacheName, url, error);
      }),
  );
}

/**
 * Fetch a URL, cache the response if successful, and return it.
 * On network failure returns a 502 (never HTML) because this is used
 * for subresource fetches (audio, images, JS) where HTML is invalid.
 */
async function fetchAndCache(event, url, cacheName) {
  try {
    const response = await fetch(url);
    if (response.ok) {
      storeInCache(event, url, response.clone(), cacheName);
    }
    return response;
  } catch {
    return new Response("Service Unavailable: Offline", { status: 502 });
  }
}

// ── Strategies ──────────────────────────────────────────────────────────

/**
 * CacheFirst – serve from cache if present, otherwise fetch and cache.
 * Never re-fetches a cached entry.
 * Used for: /_next/static/* (hash‑versioned assets).
 */
async function cacheFirst(event, cacheName) {
  const url = event.request.url;

  const cached = await fromCache(url, cacheName);
  if (cached) return cached;

  return fetchAndCache(event, url, cacheName);
}

/**
 * NetworkFirst – try the network; on failure serve from cache if available,
 * otherwise show offline fallback.
 * Used for: / (start-url).
 */
async function networkFirst(event, cacheName) {
  const { request } = event;
  const url = request.url;

  try {
    const response = await fetch(request);
    if (response.ok) {
      storeInCache(event, url, response.clone(), cacheName);
    }
    return response;
  } catch {
    // Network unavailable – try cache
    const cached = await fromCache(url, cacheName);
    if (cached) return cached;
    return serveOfflineFallback(request);
  }
}

/**
 * NavigateCacheFirst – for navigation requests (HTML pages).
 *
 * 1. Try serving from cache first (app shell or full page).
 * 2. Simultaneously try fetching from network; on success update the cache.
 * 3. If cache has a hit, return cached immediately and update cache in
 *    background (stale-while-revalidate pattern for navigations).
 * 4. If cache miss and network succeeds, cache and return.
 * 5. If both miss/fail, show offline fallback.
 *
 * Used for: /story/*, /downloads, /[course_id] (navigation mode only).
 */
async function navigateCacheFirst(event, cacheName) {
  const { request } = event;
  const url = request.url;

  // Try cache first
  const cached = await fromCache(url, cacheName);
  if (cached) {
    // Re-fetch in background to update the cache for next time
    event.waitUntil(
      fetch(request)
        .then((response) => {
          if (response.ok) storeInCache(event, url, response.clone(), cacheName);
        })
        .catch(() => {}),
    );
    return cached;
  }

  // Cache miss – try network
  try {
    const response = await fetch(request);
    if (response.ok) {
      storeInCache(event, url, response.clone(), cacheName);
    }
    return response;
  } catch {
    return serveOfflineFallback(request);
  }
}

/**
 * StaleWhileRevalidate – serve from cache immediately; re‑fetch in
 * background on every access. If not cached, fetch and cache.
 * Used for: audio (vercel-storage), illustrations (duolingo CDN).
 */
async function staleWhileRevalidate(event, cacheName) {
  const { request } = event;
  const url = request.url;

  const cached = await fromCache(url, cacheName);
  if (cached) {
    // Re‑fetch in background; update cache on success.
    event.waitUntil(
      fetch(request)
        .then((response) => {
          if (response.ok) storeInCache(event, url, response.clone(), cacheName);
        })
        .catch(() => {}),
    );
    return cached;
  }

  return fetchAndCache(event, url, cacheName);
}

// ── Offline fallback ────────────────────────────────────────────────────

function serveOfflineFallback(request) {
  if (request) {
    const accept = request.headers.get("Accept") || "";
    const isNavigation = accept.includes("text/html");
    if (!isNavigation) {
      return new Response("Service Unavailable: Offline", { status: 502 });
    }
  }

  // Determine the URL to show in the offline page
  const fallbackUrl = request ? request.url : "/";

  return new Response(generateOfflinePage(fallbackUrl), {
    status: 200,
    statusText: "OK",
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Generate an offline HTML page that loads content from IndexedDB when
 * available. All JavaScript runs client-side in the browser using raw
 * IndexedDB API (no external dependencies).
 *
 * Route detection:
 *   /^\\/[^/]+-[^/]+/  →  course page (list stories from IndexedDB)
 *   /story/\\d+        →  story reader (render story from IndexedDB)
 *   /downloads         →  downloads manager
 *   everything else    →  generic "You&#39;re offline" message
 */
function generateOfflinePage(fallbackUrl) {
  const url = new URL(fallbackUrl, self.location?.origin || "https://duostories.org");
  const pathname = url.pathname;
  const isCoursePage = /^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname);
  const isStoryPage = /^\/story\/\d+$/.test(pathname);

  // Template — all JS runs in the browser, none in the SW.
  return OFFLINE_SHELL
    .replace("<!--PAGE_TYPE-->", isStoryPage ? "story" : isCoursePage ? "course" : "default")
    .replace("<!--COURSE_ID-->", pathname.replace(/^\//, "").replace(/\/.*$/, ""))
    .replace("<!--STORY_ID-->", pathname.startsWith("/story/") ? pathname.replace("/story/", "") : "0");
}

const OFFLINE_SHELL = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline — Duostories</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-height:100vh;padding:1rem 2rem;background:#f5f5f5;color:#333;line-height:1.6}
h1{font-size:1.5rem;margin-bottom:.5rem}
h2{font-size:1.1rem}
p{color:#666}
.offline{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:80vh;text-align:center}
.offline h1{font-size:2rem}
.offline .btn{display:inline-block;padding:.75rem 1.5rem;font-size:1rem;border:1px solid #ccc;border-radius:8px;cursor:pointer;margin-top:1.5rem;background:#fff;text-decoration:none;color:#333}
.loading{text-align:center;padding:3rem;color:#999}
a{color:#1a73e8;text-decoration:none}
a:hover{text-decoration:underline}
.section-title{font-size:1rem;font-weight:600;margin:.5rem 0;padding:.35rem 0;border-bottom:1px solid #e0e0e0;color:#555}
.reader{max-width:700px;margin:0 auto;padding:1rem}
.line{padding:.6rem 0;border-bottom:1px solid #e0e0e0}
.line:last-child{border-bottom:none}
.line-text{font-size:1.1rem;margin-bottom:.15rem}
.line-hint{font-size:.85rem;color:#888;margin-bottom:.2rem}
.nav{display:flex;justify-content:space-between;align-items:center;padding:.6rem 0;margin-top:.75rem;border-top:1px solid #e0e0e0}
.nav button{padding:.4rem .8rem;border:1px solid #aaa;border-radius:5px;cursor:pointer;background:#f8f8f8;font-size:.9rem}
.nav button:disabled{opacity:.4}
.nav .count{font-size:.8rem;color:#888;flex:1;text-align:center}
.cpl-btn{display:block;width:100%;padding:.6rem;margin-top:.75rem;border:1px solid #1a73e8;border-radius:7px;cursor:pointer;background:#1a73e8;color:#fff;font-size:.95rem;font-weight:600}
.cpl-btn:disabled{opacity:.6;background:#ccc;color:#666;border-color:#ccc}
.toast{position:fixed;bottom:2rem;left:50%;transform:translateX(-50%);padding:.6rem 1.2rem;border-radius:7px;background:#333;color:#fff;font-size:.85rem;opacity:0;transition:opacity .3s;z-index:100}
.toast.show{opacity:1}
.dl-card{border:1px solid #e0e0e0;border-radius:8px;padding:.6rem .8rem;margin-bottom:.6rem}
.dl-card h3{font-size:1rem;margin:0}
.dl-card p{font-size:.8rem;color:#888;margin:.2rem 0}
</style>
</head>
<body>
<div id="app"><div class="loading">&#x1f4e1; Loading offline content&hellip;</div></div>
<script>
(function(){
var DB="duostories-offline",VER=1;
var P = window.location.pathname, A = document.getElementById("app");
var PT = "<!--PAGE_TYPE-->", CID = "<!--COURSE_ID-->", SID = "<!--STORY_ID-->";

// === IndexedDB helpers ===
function op(db,f){return new Promise(function(r,e){
  var req=f(db);req.onsuccess=function(){r(req.result)};req.onerror=function(ev){e(ev.target.error)};
})}
function openDB(){return op(indexedDB,function(db){return db.open(DB,VER)})}
function all(st){return op(st,function(s){return s.getAll()})}
function byIdx(st,nm,v){return op(st,function(s){var i=s.index(nm);return i.getAll(v)})}
function byKey(st,k){return op(st,function(s){return s.get(k)})}
function put(st,v){return op(st,function(s){return s.put(v)})}
function add(st,v){return op(st,function(s){return s.add(v)})}
function esc(s){return(typeof s=="string"?s:"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
function sizeFmt(b){if(b<1024)return b+" B";var kb=b/1024;if(kb<1024)return kb.toFixed(1)+" KB";return(kb/1024).toFixed(1)+" MB"}
function showToast(m){var t=document.getElementById("toast");if(!t)return;t.textContent=m;t.classList.add("show");setTimeout(function(){t.classList.remove("show")},3000)}

// === Shells ===
function offlineMsg(){A.innerHTML='<div class="offline"><div style="font-size:3.5rem;margin-bottom:.75rem">📡</div><h1>You&rsquo;re offline</h1><p style="margin-top:.5rem">This page isn&rsquo;t available offline. Check your connection and try again.</p><p style="margin-top:.25rem;color:#888">Stories you&rsquo;ve read before are still available.</p><div style="margin-top:1rem"><a class="btn" href="/downloads">Downloaded stories →</a></div><a class="btn" href="/" style="margin-top:.5rem">← Home</a></div>'}

// === Course page ===
async function renderCourse(cs){
  try{
    var db=await openDB();
    var tx=db.transaction("stories,courses","readonly");
    var ss=tx.objectStore("stories"),cs2=tx.objectStore("courses");
    var course=await byKey(cs2,cs),stories=await byIdx(ss,"by_course",cs);
    if(!course&&stories.length===0){tx.done();offlineMsg();return}
    var h='<div style="max-width:700px;margin:0 auto;padding:1rem">';
    h+='<p style="font-size:.85rem;margin-bottom:.5rem"><a href="/downloads">Downloads</a> &middot; <a href="/">Home</a></p>';
    h+='<h1>'+esc(cs)+'</h1>';
    if(course&&course.storyCount)h+='<p style="font-size:.85rem;color:#888;margin-bottom:.5rem">'+course.storyCount+' story'+(course.storyCount!==1?"ies":"y")+'</p>';
    else h+='<p style="font-size:.85rem;color:#888;margin-bottom:.5rem">'+stories.length+' story'+(stories.length!==1?"ies":"y")+' cached</p>';
    if(stories.length>0){
      h+='<div class="section-title">Stories</div><ul style="list-style:none;padding:0">';
      stories.sort(function(a,b){return(a.data&&b.data)?(a.data.set_id-b.data.set_id||a.data.id-b.data.id):(a.storyId-b.storyId)});
      for(var i=0;i<stories.length;i++){
        var s=stories[i],sd=s.data||{},nm=sd.from_language_name||sd.name||"Story "+s.storyId;
        h+='<li style="padding:.3rem 0"><a href="/story/'+s.storyId+'" style="display:block;padding:.35rem .5rem;border-radius:4px">'+esc(nm)+'</a></li>';
      }
      h+='</ul>';
    }else h+='<p style="color:#888;margin-top:.75rem">No cached stories yet.</p>';
    h+='</div>';tx.done();A.innerHTML=h;
  }catch(e){offlineMsg()}
}

// === Story reader ===
var _lines=[],_idx=0,_sid=0,_cs="",_dbTx=null;

function showLine(i){
  var c=document.getElementById("lc");if(!c||i<0||i>=_lines.length)return;
  var l=_lines[i];
  c.innerHTML='<div class="line"><div class="line-text">'+esc(l.t)+'</div>'+(l.r?('<div class="line-hint">'+esc(l.r)+'</div>'):'')+'</div>';
  document.getElementById("lcnt").textContent=(i+1)+" / "+_lines.length;
  document.getElementById("pb").disabled=i===0;
  document.getElementById("nb").disabled=i>=_lines.length-1;
}
window.sl=showLine;
function prevL(){if(_idx>0){_idx--;showLine(_idx)}}
function nextL(){if(_idx<_lines.length-1){_idx++;showLine(_idx)}}
window.pl=prevL;window.nl=nextL;

function completeSt(){
  var btn=document.getElementById("cb");if(!btn||btn.disabled)return;
  btn.disabled=true;btn.textContent="Saving…";
  openDB().then(function(db){
    var tx=db.transaction("progress,pendingQueue","readwrite");
    var ps=tx.objectStore("progress"),qs=tx.objectStore("pendingQueue");
    return byKey(ps,_cs).then(function(p){
      var dm=p?JSON.parse(JSON.stringify(p.doneMap)):{};
      dm[String(_sid)]=Date.now();
      return put(ps,{courseShort:_cs,doneMap:dm,lastSynced:Date.now()}).then(function(){
        return add(qs,{type:"completion",payload:{storyId:_sid,time:Date.now()},createdAt:Date.now(),retries:0}).then(function(){
          tx.done();
          btn.textContent="✓ Completed";btn.disabled=true;
          showToast("Saved offline — will sync when online");
        });
      });
    }).catch(function(e){tx.done();throw e});
  }).catch(function(){
    btn.textContent="Mark as completed";btn.disabled=false;
    showToast("Failed to save");
  });
}
window.cs=completeSt;

async function renderStory(sidStr){
  var sid=parseInt(sidStr,10);
  if(!Number.isSafeInteger(sid)||sid<=0){offlineMsg();return}
  try{
    var db=await openDB();
    var tx=db.transaction("stories,progress,pendingQueue","readwrite");
    var ss=tx.objectStore("stories"),ps=tx.objectStore("progress");
    var cached=await byKey(ss,sid);
    if(!cached||!cached.data){tx.done();offlineMsg();return}
    var sd=cached.data,cs=sd.course_short||"",elems=sd.elements||[];
    _lines=elems.filter(function(e){return e.type==="line"}).map(function(l){return{t:l.text||"",r:l.hint||l.translation||""}});
    _idx=0;_sid=sid;_cs=cs;_dbTx=tx;

    var prog=await byKey(ps,cs),doneMap=prog?(prog.doneMap||{}):{};
    var already=doneMap[String(sid)]!==undefined;
    var nm=sd.from_language_name||sd.name||"Story "+sid,total=_lines.length;

    var h='<div class="reader">';
    h+='<p style="font-size:.85rem;margin-bottom:.3rem"><a href="/'+esc(cs)+'">← Back to course</a></p>';
    h+='<h1>'+esc(nm)+'</h1>';
    if(total===0){h+='<p style="color:#888;margin-top:.75rem">No lines in this story.</p>';h+='</div>';A.innerHTML=h;tx.done();return}
    h+='<div id="lc" style="margin-top:.5rem"></div>';
    h+='<div class="nav"><button id="pb" onclick="pl()" disabled>← Back</button>';
    h+='<span class="count" id="lcnt">1 / '+total+'</span>';
    h+='<button id="nb" onclick="nl()">Next →</button></div>';
    h+='<button class="cpl-btn" id="cb" onclick="cs()"'+(already?' disabled':'')+'>'+(already?'✓ Completed':'Mark as completed')+'</button>';
    h+='<div id="toast" class="toast"></div></div>';
    A.innerHTML=h;
    showLine(0);
  }catch(e){offlineMsg()}
}

// === Router ===
if(PT==="story"){renderStory(SID)}
else if(PT==="course"){renderCourse(CID)}
else{offlineMsg()}

})();
<\/script>
</body>
</html>`;