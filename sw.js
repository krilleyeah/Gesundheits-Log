importScripts('./app-config.js');

// Cache name per version. (The old regex /\\./g matched a backslash, not a dot.)
const CACHE='gesundheitstagebuch-' + APP_CONFIG.VERSION.replace(/\./g, '-');
const APP_SHELL=['./','./index.html','./app.js','./welcome-init.js','./app-config.js','./styles.css','./manifest.webmanifest','./gesundheitslog-logo.png','./icon-192-v224.png','./icon-512-v224.png','./apple-touch-icon-v224.png','./datenschutz.html','./impressum.html'];
// Code and config are always fetched network-first so a new release is never mixed with old cached code.
const NETWORK_FIRST=['/app-config.js','/app.js','/welcome-init.js','/styles.css'];

self.addEventListener('install',event=>{
  // cache:'reload' bypasses the browser HTTP cache so the new version really installs the new files.
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(APP_SHELL.map(url=>new Request(url,{cache:'reload'})))));
});

self.addEventListener('activate',event=>{
  event.waitUntil(
    caches.keys()
      .then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key))))
      .then(()=>self.clients.claim())
  );
});

const networkFirst=async request=>{
  const cache=await caches.open(CACHE);
  try{
    const response=await fetch(request,{cache:'no-store'});
    // Do not cache requests with a query string (the update check uses ?check=<timestamp> and would fill the cache).
    if(response&&response.ok&&!new URL(request.url).search)await cache.put(request,response.clone());
    return response;
  }catch(error){
    return (await cache.match(request,{ignoreSearch:true}))||Response.error();
  }
};

self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET') return;
  const url=new URL(request.url);
  if(url.origin!==self.location.origin) return;

  if(NETWORK_FIRST.some(path=>url.pathname.endsWith(path))){
    event.respondWith(networkFirst(request));
    return;
  }

  // Page navigations: network first, cache when offline.
  if(request.mode==='navigate'){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE);
      const isApp=url.pathname.endsWith('/')||url.pathname.endsWith('/index.html');
      try{
        const response=await fetch(request,{cache:'no-store'});
        if(response&&response.ok){
          if(isApp){
            await cache.put('./index.html',response.clone());
            await cache.put('./',response.clone());
          }else{
            // BUG FIX: other pages (Datenschutz, Impressum) used to overwrite the cached start page.
            await cache.put(request,response.clone());
          }
        }
        return response;
      }catch(error){
        return (await cache.match(request))||(isApp?await cache.match('./index.html'):null)||Response.error();
      }
    })());
    return;
  }

  // Everything else (icons, logo ...): cache first.
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const cached=await cache.match(request);
    if(cached) return cached;
    try{
      const response=await fetch(request,{cache:'no-cache'});
      if(response&&response.ok) await cache.put(request,response.clone());
      return response;
    }catch(error){
      return Response.error();
    }
  })());
});

self.addEventListener('message',event=>{
  if(event.data && event.data.type==='SKIP_WAITING') self.skipWaiting();
});
