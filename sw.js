importScripts('./app-config.js');

const CACHE='gesundheitstagebuch-' + APP_CONFIG.VERSION.replace(/\\./g, '-');
const APP_SHELL=['./','./index.html','./app-config.js','./styles.css','./manifest.webmanifest','./icon-192-v223.png','./icon-512-v223.png','./apple-touch-icon-v223.png','./datenschutz.html','./impressum.html'];

self.addEventListener('install',event=>{
  // Install the complete app shell and wait until the page confirms that
  // IndexedDB initialization has completed before activating this worker.
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(APP_SHELL)));
});

self.addEventListener('activate',event=>{
  event.waitUntil(
    caches.keys()
      .then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key))))
      .then(()=>self.clients.claim())
  );
});

self.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET') return;
  const url=new URL(request.url);
  if(url.origin!==self.location.origin) return;

  // Always check the network for the version config; a stale cached
  // app-config.js would make the UI display an old version after an update.
  // The deployment version must always come directly from the server.
  // Never serve version.json from the service-worker cache.
  if(url.pathname.endsWith('/version.json')){
    event.respondWith(fetch(request,{cache:'no-store'}));
    return;
  }

  if(url.pathname.endsWith('/app-config.js')){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE);
      try{
        const response=await fetch(request,{cache:'no-store'});
        if(response && response.ok) await cache.put(request,response.clone());
        return response;
      }catch(error){
        return (await cache.match(request)) || Response.error();
      }
    })());
    return;
  }

  // Styles must be refreshed from the server so published CSS changes
  // are not hidden by an older service-worker cache. Keep an offline fallback.
  if(url.pathname.endsWith('/styles.css')){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE);
      try{
        const response=await fetch(request,{cache:'no-store'});
        if(response && response.ok) await cache.put(request,response.clone());
        return response;
      }catch(error){
        return (await cache.match(request)) || Response.error();
      }
    })());
    return;
  }

  // Navigation requests check the network so published HTML versions
  // are available on the next full load. Use the cache when offline.
  if(request.mode==='navigate'){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE);
      try{
        const response=await fetch(request,{cache:'no-store'});
        if(response && response.ok){
          await cache.put('./index.html',response.clone());
          await cache.put('./',response.clone());
        }
        return response;
      }catch(error){
        return (await cache.match(request)) || (await cache.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const cached=await cache.match(request);
    if(cached) return cached;
    try{
      const response=await fetch(request,{cache:'no-cache'});
      if(response && response.ok) await cache.put(request,response.clone());
      return response;
    }catch(error){
      return Response.error();
    }
  })());
});

self.addEventListener('message',event=>{
  if(event.data && event.data.type==='SKIP_WAITING') self.skipWaiting();
});
