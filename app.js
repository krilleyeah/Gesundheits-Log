(function(){
  const revealStartupProblem=message=>{
    const status=document.getElementById('welcomeUpdateStatus');
    if(status){status.classList.remove('sr-only');status.textContent=message;}
  };
  window.addEventListener('error',event=>{
    revealStartupProblem('App-Fehler: '+(event.message||'Unbekannter JavaScript-Fehler'));
  });
  window.addEventListener('unhandledrejection',event=>{
    const detail=event.reason&&event.reason.message?event.reason.message:String(event.reason||'Unbekannter Fehler');
    revealStartupProblem('App-Fehler: '+detail);
  });
  // Keep the startup watchdog as a diagnostic; no reload action is offered.
  window.setTimeout(()=>{
    if(!window.__gesundheitsLogReady)revealStartupProblem('Die App ist nach 30 Sekunden noch nicht vollständig gestartet. Es liegt möglicherweise ein Initialisierungsfehler vor.');
  },30000);
})();
// Close every native date picker as soon as the user selects a date.
document.querySelectorAll('input[type="date"]').forEach(field=>field.addEventListener('change',()=>setTimeout(()=>field.blur(),0)));

function renderAppVersion(){
  document.querySelectorAll('[data-app-version]').forEach(node=>{node.textContent=APP_CONFIG.VERSION;});
  const headingVersion=document.querySelector('.app-version');
  if(headingVersion)headingVersion.setAttribute('aria-label','App-Version '+APP_CONFIG.VERSION);
}
renderAppVersion();
// Shorthand for document.querySelector.
const $=s=>document.querySelector(s);
// Last valid medication start date; used as a fallback if the date input is cleared before saving.
let medStartDraft='';
const medStartInput=$('#medStart');
// Returns the value only if it is a real calendar date in YYYY-MM-DD form, otherwise ''.
function normalizeMedStart(value){
  if(typeof value!=='string')return '';
  const v=value.trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return '';
  const [y,m,d]=v.split('-').map(Number);
  const check=new Date(Date.UTC(y,m-1,d));
  return check.getUTCFullYear()===y&&check.getUTCMonth()===m-1&&check.getUTCDate()===d?v:'';
}
function captureMedStart(){medStartDraft=normalizeMedStart(medStartInput.value);return medStartDraft;}
['input','change','blur'].forEach(eventName=>medStartInput.addEventListener(eventName,captureMedStart));

// Published-version checks run at startup and when returning from the background.
// A confirmed version change is the only condition that triggers a page reload.
const UPDATE_RELOAD_VERSION_KEY='gesundheitslog_update_reload_version';
const UPDATE_CHECK_COOLDOWN_MS=10000;
let appWasHidden=false;
let updateCheckPromise=null;
let lastUpdateCheckAt=0;
let serviceWorkerRegistration=null;
let appDatabaseInitialized=false;

// --- Persisted view state: remember the open tab and scroll position across update reloads ---
async function storeCurrentView(tab,scrollY=window.scrollY){
  const view={tab,scrollY:Number.isFinite(scrollY)?scrollY:0};
  try{await writeStoredValue('appState','lastView',view);}
  catch(error){console.warn('Ansicht konnte nicht in IndexedDB gespeichert werden:',error);}
}
async function saveViewBeforeReload(){
  const active=menuPanel.querySelector('button[data-tab][aria-current="page"]');
  const view={tab:active?active.dataset.tab:'diary',scrollY:window.scrollY};
  await writeStoredValue('appState','lastView',view);
}
// Re-opens the saved tab and scroll position; silently ignores missing or invalid data.
async function restoreViewAfterReload(){
  let saved=null;
  try{saved=await readStoredValue('appState','lastView');}
  catch(error){console.warn('Gespeicherte Ansicht konnte nicht aus IndexedDB gelesen werden:',error);}
  if(!saved||typeof saved.tab!=='string')return;
  if(!TAB_IDS.includes(saved.tab))return;
  showTab(saved.tab);
  requestAnimationFrame(()=>window.scrollTo({top:Number.isFinite(saved.scrollY)?saved.scrollY:0,behavior:'instant'}));
}
// Fetches app-config.js without cache and compares its VERSION with the running one.
// The attempted version is stored in sessionStorage so a failed update cannot cause a reload loop.
async function checkForPublishedUpdate({force=false}={}){
  if(!appDatabaseInitialized)return;
  if(updateCheckPromise)return updateCheckPromise;
  const now=Date.now();
  if(!force&&lastUpdateCheckAt&&(now-lastUpdateCheckAt)<UPDATE_CHECK_COOLDOWN_MS)return;
  lastUpdateCheckAt=now;
  updateCheckPromise=(async()=>{
    try{
      const response=await fetch('./app-config.js?check='+Date.now(),{cache:'no-store'});
      if(!response.ok)return;
      const publishedSource=await response.text();
      const publishedMatch=publishedSource.match(/VERSION\s*:\s*['"]([^'"]+)['"]/);
      if(!publishedMatch||publishedMatch[1]===APP_CONFIG.VERSION)return;
      const publishedVersion=publishedMatch[1];
      let attemptedVersion='';
      try{attemptedVersion=sessionStorage.getItem(UPDATE_RELOAD_VERSION_KEY)||'';}catch(error){}
      if(attemptedVersion===publishedVersion)return;
      try{sessionStorage.setItem(UPDATE_RELOAD_VERSION_KEY,publishedVersion);}catch(error){}
      await saveViewBeforeReload();
      // Navigation requests are network-first in sw.js, so a confirmed version
      // change can safely reload the page without clearing user data or caches.
      window.location.reload();
    }catch(error){
      // If the server cannot confirm a version, stay on the current page.
      console.warn('Update-Prüfung fehlgeschlagen; aktuelle Ansicht bleibt geöffnet:',error);
    }finally{
      updateCheckPromise=null;
    }
  })();
  return updateCheckPromise;
}
// (visibilitychange / pageshow / focus are handled in ONE place at the end of this file.)

// Register the worker once. A newly installed worker is activated only after
// the database has initialized, so it cannot interrupt an active DB operation.
if('serviceWorker' in navigator){
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'})
    .then(registration=>{
      serviceWorkerRegistration=registration;
      const activateWaiting=()=>{if(appDatabaseInitialized&&registration.waiting)registration.waiting.postMessage({type:'SKIP_WAITING'});};
      activateWaiting();
      registration.addEventListener('updatefound',()=>{
        const installing=registration.installing;
        if(!installing)return;
        installing.addEventListener('statechange',()=>{if(installing.state==='installed')activateWaiting();});
      });
      registration.update().catch(error=>console.warn('Service-Worker-Prüfung fehlgeschlagen:',error));
      return registration;
    })
    .catch(error=>console.warn('Service Worker konnte nicht registriert werden:',error));
}
// IndexedDB name and schema version; a version bump needs a matching upgrade path in openDB().
const DB_NAME='gesundheitstagebuch', DB_VERSION=4;
// In-memory copies of the stored data: entries are keyed by date (YYYY-MM-DD).
let db, entries={}, meds={list:[]}, conditions=[], events=[], current={}, editingMed=null, editingCondition=null, editingEvent=null, appliedEntryQuery="";
// Rating scales of the diary as [key, label, hint].
const fields=[['mood','Stimmung','1 = sehr schlecht, 10 = sehr gut'],['drive','Antrieb','1 = gar keiner, 10 = viel'],['joy','Freude','1 = keine, 10 = viel']];
// Local-time date helpers (avoid the UTC shift of toISOString): iso() gives YYYY-MM-DD, de() gives DD.MM.YYYY.
const pad=n=>String(n).padStart(2,'0');
const iso=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const de=s=>{const p=s.split('-');return p[2]+'.'+p[1]+'.'+p[0]};
function localTodayISO(){return iso(new Date());}
// Sets the date picker's max to today (local time) and returns today's date; called again on resume
// because the calendar day may change while the app is in the background.
function updateDiaryDateLimit(){
  const now=new Date();
  const todayISO=iso(now);
  $('#date').max=todayISO;
  // The separate date line in the header was removed; the date picker stays active.
  return todayISO;
}
let activeEntryDate=updateDiaryDateLimit();
$('#date').value=activeEntryDate;
function setEntryDateToToday(){activeEntryDate=updateDiaryDateLimit();$('#date').value=activeEntryDate;}
// A long-running app (especially an iOS PWA that is only frozen, not restarted) may miss resume events and keep
// yesterday's max. Refresh it right before the picker opens and once a minute so today is always selectable.
['pointerdown','touchstart','focus'].forEach(type=>$('#date').addEventListener(type,updateDiaryDateLimit,{passive:true}));
setInterval(()=>{if(document.visibilityState==='visible')updateDiaryDateLimit();},60000);
function shiftDiaryDate(days){
  const currentDate=new Date(activeEntryDate+'T12:00:00');
  currentDate.setDate(currentDate.getDate()+days);
  const target=iso(currentDate);
  if(target>localTodayISO())return;
  changeDiaryDate(target);
}
// Switches the diary to the given date (never after today) after saving pending input.
async function changeDiaryDate(target){
  if(!target||target>localTodayISO())return;
  await flushAutoSave();
  activeEntryDate=target;
  $('#date').value=target;
  fill(target);
  $('#status').textContent='';
  updateDiaryDateNavigation();
}
function updateDiaryDateNavigation(){
  const previous=new Date(activeEntryDate+'T12:00:00');
  previous.setDate(previous.getDate()-1);
  $('#previousDiaryDay').disabled=iso(previous)>localTodayISO();
  const next=new Date(activeEntryDate+'T12:00:00');
  next.setDate(next.getDate()+1);
  $('#nextDiaryDay').disabled=iso(next)>localTodayISO();
}
$('#previousDiaryDay').addEventListener('click',()=>shiftDiaryDate(-1));
$('#nextDiaryDay').addEventListener('click',()=>shiftDiaryDate(1));



// --- Internal backups -------------------------------------------------------------------------
// Keep the two newest verified internal snapshots with monotonically increasing revisions.
// The localStorage keys below track the integrity state of the main database:
//  - CHANGE_PENDING: a write has started but is not yet confirmed (a leftover flag means an interrupted write)
//  - MAIN_DB_CHECKPOINT: fingerprint of the last confirmed database state
//  - INTENTIONAL_CLEAR / LEGACY_AMBIGUOUS_MARKER: distinguish "user deleted everything" from data loss
//  - RECOVERY_ACCEPTED / CONFLICT_DISMISSED: remember the user's decision in the recovery dialogs
const INTERNAL_BACKUP_DB='gesundheitstagebuch-interne-sicherung';
const INTERNAL_BACKUP_STORE='snapshots';
const INTERNAL_BACKUP_KEEP=APP_CONFIG.INTERNAL_BACKUP_KEEP;
const INTENTIONAL_CLEAR_KEY='gesundheitslog-intentional-clear-v2';
const LEGACY_AMBIGUOUS_MARKER_KEY='gesundheitslog-intentional-clear-v1';
const INTERNAL_CHANGE_PENDING_KEY='gesundheitslog-main-change-pending-v1';
const MAIN_DB_CHECKPOINT_KEY='gesundheitslog-main-db-checkpoint-v1';
const INTERNAL_RECOVERY_ACCEPTED_KEY='gesundheitslog-recovery-accepted-v1';
const INTERNAL_CONFLICT_DISMISSED_KEY='gesundheitslog-integrity-conflict-dismissed-v1';
let internalBackupTimer=null;
let internalBackupRunning=Promise.resolve();
let mainDatabaseMutationQueue=Promise.resolve();
let suppressInternalBackup=false;

// Set before every database write; cleared again once the write is confirmed or failed.
function markInternalBackupPending(){
  try{localStorage.setItem(INTERNAL_CHANGE_PENDING_KEY,String(Date.now()));}
  catch(error){throw new Error('Der Integritätsstatus konnte nicht vorbereitet werden. Die Änderung wurde nicht gespeichert.');}
}

function clearInternalBackupPending(){
  try{localStorage.removeItem(INTERNAL_CHANGE_PENDING_KEY);}catch(error){}
}

// SHA-256 (hex) over the canonical content signature of a backup object.
async function backupSha256(data){
  if(!globalThis.crypto?.subtle)throw new Error('Die Integritätsprüfung ist in diesem Browser nicht verfügbar.');
  const bytes=new TextEncoder().encode(backupContentSignature(data));
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join('');
}

async function mainDatabaseFingerprint(data){
  const snapshot={...data,authorName:''};
  return backupSha256(snapshot);
}

// Stores the fingerprint of the current database state as the new "last confirmed" checkpoint.
async function updateMainDatabaseCheckpoint(data){
  const snapshot=data||await exportBackup();
  if(!validateBackupData(snapshot))throw new Error('Der aktuelle Datenbestand ist nicht vollständig prüfbar.');
  const fingerprint=await mainDatabaseFingerprint(snapshot);
  localStorage.setItem(MAIN_DB_CHECKPOINT_KEY,fingerprint);
  clearInternalBackupPending();
  try{localStorage.removeItem(INTERNAL_CONFLICT_DISMISSED_KEY);}catch(error){}
  return fingerprint;
}

// Runs a main-database write serialized with all others: flags the change as pending first and
// refreshes the integrity checkpoint after the transaction committed.
function runMainDatabaseMutation(operation){
  const execute=async()=>{
    markInternalBackupPending();
    let transactionCommitted=false;
    try{
      const result=await operation();
      transactionCommitted=true;
      try{await updateMainDatabaseCheckpoint();}
      catch(error){console.warn('Datenbankänderung wurde gespeichert, der Integritätsprüfpunkt konnte aber nicht aktualisiert werden:',error);}
      return result;
    }catch(error){
      if(!transactionCommitted)clearInternalBackupPending();
      throw error;
    }
  };
  const task=mainDatabaseMutationQueue.then(execute,execute);
  mainDatabaseMutationQueue=task.catch(()=>{});
  return task;
}

function openInternalBackupDB(){
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(INTERNAL_BACKUP_DB,1);
    request.onupgradeneeded=()=>{
      if(!request.result.objectStoreNames.contains(INTERNAL_BACKUP_STORE)){
        request.result.createObjectStore(INTERNAL_BACKUP_STORE,{keyPath:'id'});
      }
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error||new Error('Interne Sicherung konnte nicht geöffnet werden.'));
  });
}

async function readInternalBackupRecords(){
  const backupDb=await openInternalBackupDB();
  try{
    return await new Promise((resolve,reject)=>{
      const transaction=backupDb.transaction(INTERNAL_BACKUP_STORE,'readonly');
      const request=transaction.objectStore(INTERNAL_BACKUP_STORE).getAll();
      let records=[];
      let settled=false;
      const fail=error=>{
        if(settled)return;
        settled=true;
        reject(error||new Error('Sicherungen konnten nicht gelesen werden.'));
      };
      request.onsuccess=()=>{records=request.result||[];};
      request.onerror=()=>fail(request.error);
      transaction.oncomplete=()=>{
        if(settled)return;
        settled=true;
        resolve(records);
      };
      transaction.onerror=()=>fail(transaction.error);
      transaction.onabort=()=>fail(transaction.error||new Error('Sicherungstransaktion wurde abgebrochen.'));
    });
  }finally{backupDb.close();}
}

// Strict structural validation of a backup object (also used for imports); returns true only for a fully valid file.
function validateBackupData(data){
  if(!data||typeof data!=='object'||Array.isArray(data)||
     data.format!=='gesundheitstagebuch-backup'||data.version!==3||
     !Array.isArray(data.entries)||!Array.isArray(data.medications)||
     !Array.isArray(data.conditions)||!Array.isArray(data.events))return false;
  if(data.authorName!==undefined&&typeof data.authorName!=='string')return false;
  if(data.feelingCategories!==undefined&&(!data.feelingCategories||typeof data.feelingCategories!=='object'||Array.isArray(data.feelingCategories)||!['negative','positive'].every(key=>Array.isArray(data.feelingCategories[key])&&data.feelingCategories[key].every(value=>typeof value==='string'&&value.trim())&&new Set(data.feelingCategories[key]).size===data.feelingCategories[key].length)))return false;
  const isRecord=item=>Boolean(item)&&typeof item==='object'&&!Array.isArray(item);
  const optionalString=(item,key)=>item[key]===undefined||item[key]===null||typeof item[key]==='string';
  const optionalNumber=(item,key)=>item[key]===undefined||item[key]===null||(typeof item[key]==='number'&&Number.isFinite(item[key]));
  const unique=(items,key)=>{
    const values=items.map(item=>isRecord(item)?item[key]:undefined);
    return values.every(value=>typeof value==='string'&&value.length>0)&&new Set(values).size===values.length;
  };
  const diaryStringFields=['sleep','negativeOther','positiveOther','asNeededMedicationDetails','medChanges','notes'];
  if(data.entries.some(entry=>!isRecord(entry)||typeof entry.date!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(entry.date)||
    !['mood','drive','joy'].every(key=>optionalNumber(entry,key)&&((entry[key]===undefined||entry[key]===null)||(entry[key]>=1&&entry[key]<=10)))||
    !['sys','dia','pulse','updatedAt'].every(key=>optionalNumber(entry,key))||
    !diaryStringFields.every(key=>optionalString(entry,key))||
    !['negativeFeelings','positiveFeelings'].every(key=>entry[key]===undefined||(Array.isArray(entry[key])&&entry[key].every(value=>typeof value==='string')))||
    !optionalString(entry,'asNeededMedication')||
    (entry.asNeededMedication!==undefined&&entry.asNeededMedication!==null&&!['ja','nein'].includes(entry.asNeededMedication))))return false;
  if(!unique(data.entries,'date'))return false;
  if(data.medications.some(item=>!isRecord(item)||typeof item.name!=='string'||!item.name.trim()||
    !['dose','times','startDate','stopDate','note','startDose'].every(key=>optionalString(item,key))||
    (item.doseHistory!==undefined&&(!Array.isArray(item.doseHistory)||item.doseHistory.some(change=>!isRecord(change)||typeof change.dose!=='string'||typeof change.date!=='string')))||
    (item.status!==undefined&&!['active','stopped'].includes(item.status))))return false;
  if(!unique(data.medications,'id'))return false;
  if(data.conditions.some(item=>!isRecord(item)||typeof item.name!=='string'||!item.name.trim()||
    !['since','note'].every(key=>optionalString(item,key))))return false;
  if(!unique(data.conditions,'id'))return false;
  if(data.events.some(item=>!isRecord(item)||!['title','date','text'].every(key=>optionalString(item,key))||
    !optionalNumber(item,'burden')||(item.burden!==undefined&&item.burden!==null&&(item.burden<0||item.burden>100))||(item.type!==undefined&&!['negative','positive'].includes(item.type))))return false;
  if(!unique(data.events,'id'))return false;
  return true;
}

function normalizeBackupPayload(data){
  if(!validateBackupData(data))return null;
  return {...data,entries:data.entries.map(entry=>({...entry}))};
}

// Keep only the current, supported diary-entry fields in external JSON files.
// This also prevents unknown historical properties from being re-exported.
const DIARY_ENTRY_FIELDS=[
  'date','mood','drive','joy','asNeededMedication','negativeFeelings',
  'positiveFeelings','negativeOther','positiveOther','sleep','sys','dia',
  'pulse','asNeededMedicationDetails','medChanges','notes','updatedAt'
];
function normalizeDiaryEntryForJson(entry){
  const normalized={};
  for(const field of DIARY_ENTRY_FIELDS){
    if(Object.prototype.hasOwnProperty.call(entry,field))normalized[field]=entry[field];
  }
  return normalized;
}

// Validates a stored snapshot record (revision id, timestamp, checksum format) and its payload; null if unusable.
function normalizeInternalBackupRecord(record){
  if(!record)return null;
  const data=normalizeBackupPayload(record.data);
  if(!data)return null;
  if(record.id==='latest'&&record.revision==null){
    return {id:'latest',revision:0,savedAt:record.savedAt||'',checksum:null,data,legacy:true};
  }
  if(!Number.isSafeInteger(record.revision)||record.revision<1||record.id!=='revision-'+record.revision)return null;
  if(typeof record.savedAt!=='string'||!Number.isFinite(Date.parse(record.savedAt)))return null;
  if(record.checksum!=null&&(typeof record.checksum!=='string'||! /^[a-f0-9]{64}$/i.test(record.checksum)))return null;
  return {id:record.id,revision:record.revision,savedAt:record.savedAt,checksum:record.checksum||null,data,legacy:false};
}

function storedBackupRevision(record){
  if(Number.isSafeInteger(record?.revision)&&record.revision>=0)return record.revision;
  const match=typeof record?.id==='string'?record.id.match(/^revision-(\d+)$/):null;
  return match?Number(match[1]):0;
}

function sortInternalBackupRecords(records){
  return records.sort((a,b)=>b.revision-a.revision||String(b.savedAt).localeCompare(String(a.savedAt)));
}

// Reads all snapshots, decrypts sealed ones and drops every record that fails structure or checksum checks.
async function readVerifiedInternalBackupRecords(){
  const rawRecords=await readInternalBackupRecords();
  const verified=[];
  for(const raw of rawRecords){
    // Snapshots are stored encrypted ("sealed"). Older snapshots (plaintext "data" field) are still
    // readable here, but they are replaced by sealed ones on the next successful snapshot write.
    let source=raw;
    if(raw&&raw.sealed){
      try{source={...raw,data:(await decryptRecord('snapshots',raw.sealed)).data};}
      catch(error){continue;} // wrong key or damaged ciphertext: treat as an unusable snapshot
    }
    const normalized=normalizeInternalBackupRecord(source);
    if(!normalized)continue;
    normalized.sealVersion=raw&&raw.sealed?raw.sealed.__encrypted:0; // 0 = legacy plaintext snapshot
    if(normalized.checksum){
      try{
        if(await backupSha256(normalized.data)!==normalized.checksum.toLowerCase())continue;
        normalized.integrity='sha256';
      }catch(error){continue;}
    }else{
      normalized.integrity='structural-legacy';
    }
    verified.push(normalized);
  }
  return {rawRecords,verified:sortInternalBackupRecords(verified)};
}

function totalRecordCount(data){
  return data.entries.length+data.medications.length+data.conditions.length+data.events.length;
}

// JSON serialization with sorted keys so equal data always produces identical text (needed for stable hashes).
function stableBackupSerialize(value){
  if(value===null)return 'null';
  if(value instanceof Date)return JSON.stringify(value.toISOString());
  if(Array.isArray(value))return '['+value.map(item=>item===undefined?'null':stableBackupSerialize(item)).join(',')+']';
  if(typeof value==='object'){
    const keys=Object.keys(value).filter(key=>value[key]!==undefined&&typeof value[key]!=='function').sort();
    return '{'+keys.map(key=>JSON.stringify(key)+':'+stableBackupSerialize(value[key])).join(',')+'}';
  }
  return JSON.stringify(value);
}

// Canonical text of everything that belongs to the user's data; volatile fields (e.g. export time) are excluded.
function backupContentSignature(data){
  const normalized=normalizeBackupPayload(data);
  if(!normalized)return '';
  return stableBackupSerialize({
    format:normalized.format,
    version:normalized.version,
    authorName:typeof normalized.authorName==='string'?normalized.authorName:'',
    entries:normalized.entries,
    medications:normalized.medications,
    conditions:normalized.conditions,
    events:normalized.events,
    feelingCategories:normalized.feelingCategories||null
  });
}

// Writes a new encrypted snapshot. Refuses to run (and keeps all old snapshots) when the database is in an
// unconfirmed or inconsistent state, so a broken state can never overwrite a good backup.
async function writeInternalBackup(){
  if(suppressInternalBackup)return null;
  await flushAutoSave();
  await mainDatabaseMutationQueue;
  if(internalBackupTimer){clearTimeout(internalBackupTimer);internalBackupTimer=null;}
  if(localStorage.getItem(INTERNAL_CHANGE_PENDING_KEY)){
    throw new Error('Eine Datenbankänderung ist noch nicht vollständig bestätigt. Die vorhandenen Sicherungen bleiben erhalten.');
  }

  const data=await exportBackup();
  if(!validateBackupData(data))throw new Error('Der aktuelle Datenbestand ist unvollständig. Die bisherigen Sicherungen bleiben erhalten.');
  const checkpoint=localStorage.getItem(MAIN_DB_CHECKPOINT_KEY);
  const currentChecksum=await mainDatabaseFingerprint(data);
  if(!checkpoint||checkpoint!==currentChecksum){
    throw new Error('Der aktuelle Datenbestand stimmt nicht mit dem letzten bestätigten Datenbankstand überein. Es wird keine Sicherung überschrieben.');
  }

  const existingState=await readVerifiedInternalBackupRecords();
  const newest=existingState.verified[0]||null;
  // Skip the write only if nothing changed AND the newest snapshot is already sealed with the current key
  // (after a PIN setup the key changes, so the snapshot must be rewritten once).
  if(newest&&newest.checksum&&existingState.rawRecords.length===existingState.verified.length&&
     newest.sealVersion===HEALTH_DATA_KEY_VERSION&&
     backupContentSignature(newest.data)===backupContentSignature(data)){
    try{localStorage.removeItem(INTENTIONAL_CLEAR_KEY);localStorage.removeItem(LEGACY_AMBIGUOUS_MARKER_KEY);localStorage.removeItem(INTERNAL_RECOVERY_ACCEPTED_KEY);}catch(error){}
    return newest;
  }

  const checksum=await backupSha256(data);
  // Encrypt the snapshot with the same key as the main database. Before this fix the snapshot
  // (diary, medication, conditions, events, personal data) was stored as readable plaintext.
  const sealed=await encryptRecord('snapshots',{id:'payload',data});
  const backupDb=await openInternalBackupDB();
  let committedRecord=null;
  try{
    await new Promise((resolve,reject)=>{
      const transaction=backupDb.transaction(INTERNAL_BACKUP_STORE,'readwrite');
      const store=transaction.objectStore(INTERNAL_BACKUP_STORE);
      const readRequest=store.getAll();
      let operationError=null;
      const abortWithError=error=>{
        operationError=error||new Error('Interne Sicherung fehlgeschlagen.');
        try{transaction.abort();}catch(abortError){}
      };
      readRequest.onerror=()=>abortWithError(readRequest.error);
      readRequest.onsuccess=()=>{
        try{
          const existing=readRequest.result||[];
          const byId=records=>records.slice().sort((a,b)=>String(a?.id).localeCompare(String(b?.id)));
          if(stableBackupSerialize(byId(existing))!==stableBackupSerialize(byId(existingState.rawRecords))){
            abortWithError(new Error('Die internen Sicherungen wurden parallel verändert. Bitte den Sicherungsvorgang erneut ausführen.'));
            return;
          }
          const verifiedIds=new Set(existingState.verified.map(item=>item.id));
          // Keep only verified snapshots that are sealed with the CURRENT key. Legacy plaintext snapshots
          // and snapshots sealed with the old public fallback key are dropped after this write succeeds.
          const validExisting=existingState.verified.filter(item=>verifiedIds.has(item.id)&&item.sealVersion===HEALTH_DATA_KEY_VERSION);
          const highestStoredRevision=existing.reduce((highest,item)=>Math.max(highest,storedBackupRevision(item)),0);
          const revision=highestStoredRevision+1;
          if(!Number.isSafeInteger(revision))throw new Error('Die Sicherungsrevision ist nicht mehr gültig.');
          const record={id:'revision-'+revision,revision,savedAt:new Date().toISOString(),checksum,sealed};
          const putRequest=store.put(record);
          putRequest.onerror=()=>abortWithError(putRequest.error);
          putRequest.onsuccess=()=>{
            const verifyRequest=store.get(record.id);
            verifyRequest.onerror=()=>abortWithError(verifyRequest.error);
            verifyRequest.onsuccess=()=>{
              // Read-back check of the sealed record (the plaintext is no longer stored, so compare the ciphertext).
              const stored=verifyRequest.result;
              if(!stored||stored.revision!==revision||stored.savedAt!==record.savedAt||
                 stored.checksum!==checksum||!stored.sealed||stored.sealed.ciphertext!==sealed.ciphertext){
                abortWithError(new Error('Die neue Sicherung konnte nach dem Schreiben nicht vollständig bestätigt werden.'));
                return;
              }
              const keepRecords=sortInternalBackupRecords([record,...validExisting]).slice(0,INTERNAL_BACKUP_KEEP);
              const keepIds=new Set(keepRecords.map(item=>item.id));
              existing.forEach(item=>{if(!keepIds.has(item.id))store.delete(item.id);});
              committedRecord=record;
            };
          };
        }catch(error){abortWithError(error);}
      };
      transaction.oncomplete=()=>resolve();
      transaction.onerror=()=>reject(operationError||transaction.error||new Error('Sicherungstransaktion fehlgeschlagen.'));
      transaction.onabort=()=>reject(operationError||transaction.error||new Error('Sicherungstransaktion wurde abgebrochen.'));
    });
  }finally{backupDb.close();}

  try{localStorage.removeItem(INTENTIONAL_CLEAR_KEY);localStorage.removeItem(LEGACY_AMBIGUOUS_MARKER_KEY);localStorage.removeItem(INTERNAL_RECOVERY_ACCEPTED_KEY);}catch(error){}
  return committedRecord;
}

// Debounced snapshot after data changes; runs are chained so two snapshots never overlap.
function scheduleInternalBackup(){
  if(suppressInternalBackup)return;
  clearTimeout(internalBackupTimer);
  internalBackupTimer=setTimeout(()=>{
    internalBackupRunning=internalBackupRunning.then(writeInternalBackup,writeInternalBackup)
      .catch(error=>console.warn('Interne Sicherung nicht aktualisiert:',error));
  },APP_CONFIG.INTERNAL_BACKUP_DEBOUNCE_MS);
}

// Writes a snapshot immediately (e.g. before the app goes to the background).
async function flushInternalBackup(){
  clearTimeout(internalBackupTimer);
  internalBackupTimer=null;
  internalBackupRunning=internalBackupRunning.then(writeInternalBackup,writeInternalBackup);
  await internalBackupRunning;
}

// Replaces the main database with a verified snapshot. Snapshot writing is suppressed meanwhile so the
// restore cannot trigger a new snapshot of half-restored data.
async function restoreInternalBackupRecord(record){
  suppressInternalBackup=true;
  try{
    await importBackupAtomically(record.data,{recovery:true});
    try{localStorage.removeItem(INTENTIONAL_CLEAR_KEY);localStorage.removeItem(LEGACY_AMBIGUOUS_MARKER_KEY);}catch(error){}
    const restoredData=await exportBackup();
    await updateMainDatabaseCheckpoint(restoredData);
    localStorage.setItem(INTERNAL_RECOVERY_ACCEPTED_KEY,await mainDatabaseFingerprint(restoredData));
    console.info('Interne Sicherung wiederhergestellt: Revision',record.revision,'.');
    alert('Die Sicherung Revision '+record.revision+' wurde wiederhergestellt.');
  }finally{suppressInternalBackup=false;}
}

// Asks the user how to resolve a mismatch between the main database and the last confirmed state:
// leave everything unchanged (0), keep the current data (K), or restore a numbered snapshot.
// Nothing is ever overwritten without an explicit choice.
async function resolveInternalBackupConflict(currentData,records,reason,{allowKeepCurrent=true}={}){
  const choices=records.map((record,index)=>{
    const date=record.savedAt?new Date(record.savedAt).toLocaleString('de-DE'):'Zeit unbekannt';
    const integrity=record.integrity==='sha256'?'SHA-256 geprüft':'älteres Format, strukturell geprüft';
    return (index+1)+': Revision '+record.revision+' · '+date+' · '+integrity+' · '+totalRecordCount(record.data)+' Datensätze';
  });
  const promptText='Die Hauptdatenbank weicht vom zuletzt bestätigten Stand ab.\n'+reason+'\n\nEs wird nichts automatisch überschrieben.\n'+
    (choices.length?choices.join('\n')+'\n':'Keine intakte interne Sicherung gefunden.\n')+
    '\n0: Unverändert lassen\n'+(allowKeepCurrent?'K: Aktuellen Datenbestand behalten und ausdrücklich als gültig bestätigen\n':'Der aktuelle Datenbestand ist nicht vollständig prüfbar und kann nicht übernommen werden.\n')+'\nNummer der gewünschten Sicherung'+(allowKeepCurrent?', 0 oder K':' oder 0')+' eingeben:';
  const answer=prompt(promptText,'0');
  if(answer===null||answer.trim()===''||answer.trim()==='0'){
    // Remember an explicit 'leave unchanged' decision for this exact data state.
    // This suppresses the same warning on later launches without blessing or changing the data.
    try{localStorage.setItem(INTERNAL_CONFLICT_DISMISSED_KEY,await mainDatabaseFingerprint(currentData));}catch(error){}
    return;
  }
  if(answer.trim().toLowerCase()==='k'){
    if(!allowKeepCurrent){alert('Der aktuelle Datenbestand ist beschädigt und kann nicht als gültig übernommen werden.');return;}
    try{localStorage.removeItem(INTERNAL_RECOVERY_ACCEPTED_KEY);}catch(error){}
    await updateMainDatabaseCheckpoint(currentData);
    await writeInternalBackup();
    alert('Der aktuelle Datenbestand wurde als gültig bestätigt und gesichert.');
    return;
  }
  const index=Number(answer)-1;
  if(!Number.isInteger(index)||index<0||index>=records.length){alert('Ungültige Auswahl. Die vorhandenen Daten und Sicherungen wurden nicht verändert.');return;}
  await restoreInternalBackupRecord(records[index]);
}

// Startup integrity check. Compares the fingerprint of the main database with the last confirmed checkpoint:
//  - match: normal case, only refresh the snapshot if it is outdated
//  - no checkpoint / mismatch / interrupted write / unexpectedly empty database: ask the user (see above)
//  - intentional "delete all": accept the empty state and take a fresh snapshot
async function restoreInternalBackupIfNeeded(){
  // A confirmed checkpoint with no interrupted-change markers is the normal fast path.
  // Full snapshot verification remains available whenever the state is ambiguous.
  try{
    const checkpoint=localStorage.getItem(MAIN_DB_CHECKPOINT_KEY);
    const pendingChange=Boolean(localStorage.getItem(INTERNAL_CHANGE_PENDING_KEY));
    const intentionalClear=localStorage.getItem(INTENTIONAL_CLEAR_KEY)==='1';
    const legacyAmbiguousMarker=localStorage.getItem(LEGACY_AMBIGUOUS_MARKER_KEY)==='1';
    if(checkpoint&&!pendingChange&&!intentionalClear&&!legacyAmbiguousMarker)return;
  }catch(error){
    throw new Error('Der lokale Integritätsstatus konnte nicht gelesen werden.');
  }
  const backupState=await readVerifiedInternalBackupRecords();
  const records=backupState.verified;
  const newest=records[0]||null;
  const currentData=await exportBackup();
  if(!validateBackupData(currentData)){
    if(!records.length)throw new Error('Die Hauptdatenbank ist beschädigt und es gibt keine intakte interne Sicherung. Bitte stelle ein externes JSON-Backup wieder her.');
    await resolveInternalBackupConflict(currentData,records,'Die Hauptdatenbank enthält ungültige oder unvollständige Datensätze.',{allowKeepCurrent:false});
    const recoveredData=await exportBackup();
    if(!validateBackupData(recoveredData))throw new Error('Die Hauptdatenbank bleibt unvollständig. Bitte wähle eine intakte Sicherungsrevision oder importiere ein externes JSON-Backup.');
    return;
  }
  const currentChecksum=await mainDatabaseFingerprint(currentData);
  const currentIsEmpty=totalRecordCount(currentData)===0;
  let checkpoint=null,pendingChange=false,intentionalClear=false,legacyAmbiguousMarker=false,dismissedConflict=null;
  try{
    checkpoint=localStorage.getItem(MAIN_DB_CHECKPOINT_KEY);
    dismissedConflict=localStorage.getItem(INTERNAL_CONFLICT_DISMISSED_KEY);
    pendingChange=Boolean(localStorage.getItem(INTERNAL_CHANGE_PENDING_KEY));
    intentionalClear=localStorage.getItem(INTENTIONAL_CLEAR_KEY)==='1';
    legacyAmbiguousMarker=localStorage.getItem(LEGACY_AMBIGUOUS_MARKER_KEY)==='1';
  }catch(error){throw new Error('Der lokale Integritätsstatus konnte nicht gelesen werden.');}

  // The user previously chose '0' for this exact data state. Keep everything untouched
  // and avoid showing the identical conflict again on every app launch. Any data change
  // produces a different fingerprint, and a newly established checkpoint clears this marker.
  if(dismissedConflict===currentChecksum)return;

  if(intentionalClear&&currentIsEmpty){
    await updateMainDatabaseCheckpoint(currentData);
    await writeInternalBackup();
    return;
  }

  if(intentionalClear&&checkpoint===currentChecksum){
    localStorage.removeItem(INTENTIONAL_CLEAR_KEY);
    clearInternalBackupPending();
    intentionalClear=false;
    pendingChange=false;
  }

  if(legacyAmbiguousMarker&&checkpoint===currentChecksum){
    localStorage.removeItem(LEGACY_AMBIGUOUS_MARKER_KEY);
    legacyAmbiguousMarker=false;
  }

  if(pendingChange&&checkpoint===currentChecksum){
    clearInternalBackupPending();
    pendingChange=false;
  }

  if(!checkpoint){
    if(newest&&await mainDatabaseFingerprint(newest.data)===currentChecksum){
      await updateMainDatabaseCheckpoint(currentData);
      if(legacyAmbiguousMarker){localStorage.removeItem(LEGACY_AMBIGUOUS_MARKER_KEY);legacyAmbiguousMarker=false;}
      if(!newest.checksum||backupContentSignature(newest.data)!==backupContentSignature(currentData))await writeInternalBackup();
      return;
    }
    if(backupState.rawRecords.length===0){
      await updateMainDatabaseCheckpoint(currentData);
      await writeInternalBackup();
      return;
    }
    if(currentIsEmpty&&!intentionalClear&&!legacyAmbiguousMarker&&!pendingChange&&newest){
      await resolveInternalBackupConflict(currentData,records,'Die Hauptdatenbank ist leer, aber es fehlt der Integritätsprüfpunkt. Es wird nichts automatisch überschrieben.');
      return;
    }
    await resolveInternalBackupConflict(currentData,records,'Der bisherige Integritätsprüfpunkt fehlt. Die Datenlage ist deshalb nicht eindeutig.');
    return;
  }

  if(currentChecksum===checkpoint){
    if(pendingChange)clearInternalBackupPending();
    const highestRawRevision=backupState.rawRecords.reduce((highest,item)=>Math.max(highest,storedBackupRevision(item)),0);
    let acceptedRecovery=null;
    try{acceptedRecovery=localStorage.getItem(INTERNAL_RECOVERY_ACCEPTED_KEY);}catch(error){}
    if(newest&&highestRawRevision>newest.revision&&acceptedRecovery!==currentChecksum){
      await resolveInternalBackupConflict(currentData,records,'Die neueste gespeicherte Sicherungsrevision ist beschädigt oder nicht vollständig prüfbar.');
      return;
    }
    if(!newest||backupState.rawRecords.length!==records.length||
       backupContentSignature(newest.data)!==backupContentSignature(currentData)||!newest.checksum){
      await writeInternalBackup();
    }
    return;
  }

  if(currentIsEmpty&&!intentionalClear&&!legacyAmbiguousMarker&&!pendingChange&&newest){
    await resolveInternalBackupConflict(currentData,records,'Die Hauptdatenbank ist leer und weicht vom letzten Integritätsprüfpunkt ab. Es wird nichts automatisch überschrieben.');
    return;
  }

  await resolveInternalBackupConflict(currentData,records,
    legacyAmbiguousMarker?'Ein Marker aus Version 2.60 ist mehrdeutig: Er konnte sowohl normale Änderungen als auch ein bewusstes Löschen bedeuten.':
    pendingChange?'Eine Datenbankänderung wurde unterbrochen oder ihr Abschluss konnte nicht bestätigt werden.':
    'Der gespeicherte Integritätsprüfpunkt stimmt nicht mit den aktuell gelesenen Daten überein.');
}

// --- Main database access -----------------------------------------------------------------------
// Stores: entries (key: date), meds/conditions/events (key: id), profile and appState (key/value records).
// readStoredValue / writeStoredValue / deleteStoredValue handle the small key/value stores.
function openDB(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,DB_VERSION);req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains('entries'))d.createObjectStore('entries',{keyPath:'date'});if(!d.objectStoreNames.contains('meds'))d.createObjectStore('meds',{keyPath:'id'});if(!d.objectStoreNames.contains('conditions'))d.createObjectStore('conditions',{keyPath:'id'});if(!d.objectStoreNames.contains('events'))d.createObjectStore('events',{keyPath:'id'});if(!d.objectStoreNames.contains('profile'))d.createObjectStore('profile',{keyPath:'key'});if(!d.objectStoreNames.contains('appState'))d.createObjectStore('appState',{keyPath:'key'});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
function readStoredValue(store,key){return new Promise((resolve,reject)=>{const transaction=db.transaction(store,'readonly');const request=transaction.objectStore(store).get(key);request.onsuccess=()=>{const record=request.result;(async()=>{try{const decoded=store==='profile'&&[1,2].includes(record?.__encrypted)?await decryptRecord('profile',record):record;resolve(decoded?decoded.value??null:null);}catch(error){reject(error);}})();};request.onerror=()=>reject(request.error);transaction.onerror=()=>reject(transaction.error);});}
async function writeStoredValue(store,key,value){const record={key,value};const stored=store==='profile'?await encryptRecord('profile',record):record;return new Promise((resolve,reject)=>{const transaction=db.transaction(store,'readwrite');transaction.objectStore(store).put(stored);transaction.oncomplete=()=>resolve();transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||new Error('Speichern abgebrochen'));});}
async function deleteStoredValue(store,key){return new Promise((resolve,reject)=>{const transaction=db.transaction(store,'readwrite');transaction.objectStore(store).delete(key);transaction.oncomplete=()=>resolve();transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||new Error('Löschen abgebrochen'));});}
function safeJsonParse(text){try{return JSON.parse(text);}catch(error){return null;}} // a broken legacy value must not stop the app from starting
// One-time migration of values that older versions kept in localStorage into IndexedDB.
async function migrateLegacyLocalStorage(){
  const profileKey='gesundheitslog_my_data';
  const legacyProfile=localStorage.getItem(profileKey);
  if(legacyProfile!==null){
    const current=await readStoredValue('profile','personal');
    if(current===null){const parsed=safeJsonParse(legacyProfile);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))await writeStoredValue('profile','personal',parsed);}
    const verified=await readStoredValue('profile','personal');
    if(verified!==null)localStorage.removeItem(profileKey);
  }
  const legacyView=localStorage.getItem('gesundheitslog_last_view')||localStorage.getItem('gesundheitslog_update_reload_view');
  if(legacyView!==null){if(await readStoredValue('appState','lastView')===null){const parsed=safeJsonParse(legacyView);if(parsed&&typeof parsed==='object'&&typeof parsed.tab==='string')await writeStoredValue('appState','lastView',parsed);}if(await readStoredValue('appState','lastView')!==null){localStorage.removeItem('gesundheitslog_last_view');localStorage.removeItem('gesundheitslog_update_reload_view');}}
  // The author-name feature was removed; only clean up its old key.
  try{localStorage.removeItem('gesundheitstagebuch-author');}catch(error){}
  const legacyWelcome=localStorage.getItem('gesundheitslog_welcome_seen_v2');
  if(legacyWelcome!==null){if(await readStoredValue('appState','welcomeSeen')===null)await writeStoredValue('appState','welcomeSeen',legacyWelcome);if(await readStoredValue('appState','welcomeSeen')!==null)localStorage.removeItem('gesundheitslog_welcome_seen_v2');}
}

// --- Encryption of stored records ---------------------------------------------------------------
// Key version 1 is the old built-in key (legacy data only); version 2 is the key created by the PIN setup.
// Encrypted records carry an "__encrypted" marker with the key version; other records are read as plaintext.
const LEGACY_HEALTH_DATA_KEY_PROMISE=(async()=>{const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('Gesundheits-Log fixed local data key v1 - embedded'));return crypto.subtle.importKey('raw',digest,{name:'AES-GCM'},false,['encrypt','decrypt']);})();
let HEALTH_DATA_KEY_PROMISE=LEGACY_HEALTH_DATA_KEY_PROMISE;
let HEALTH_DATA_KEY_VERSION=1;
const ENCRYPTED_STORES=new Set(['entries','meds','conditions','events']);
function recordKeyField(store){return store==='entries'?'date':store==='profile'||store==='appState'?'key':'id';}
async function encryptRecord(store,value,keyOverride){const key=keyOverride||await HEALTH_DATA_KEY_PROMISE;const version=keyOverride?2:HEALTH_DATA_KEY_VERSION;const iv=crypto.getRandomValues(new Uint8Array(12));const plaintext=new TextEncoder().encode(JSON.stringify(value));const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plaintext);return {[recordKeyField(store)]:value[recordKeyField(store)],__encrypted:version,iv:bytesToBase64(iv),ciphertext:bytesToBase64(new Uint8Array(ciphertext))};}
async function decryptRecord(store,value){if(!value||![1,2].includes(value.__encrypted))return value;const key=value.__encrypted===1?await LEGACY_HEALTH_DATA_KEY_PROMISE:await HEALTH_DATA_KEY_PROMISE;const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:base64ToBytes(value.iv)},key,base64ToBytes(value.ciphertext));return JSON.parse(new TextDecoder().decode(plaintext));}
// Re-encrypts all remaining legacy (plaintext or version 1) records with the PIN-based key.
async function migrateHealthDataEncryption(){
  // Version 2 is written only after the complete PIN-based migration succeeds.
  // New writes are encrypted automatically, so a full-store scan is unnecessary.
  if(HEALTH_DATA_KEY_VERSION===2)return;
  for(const store of ['entries','meds','conditions','events']){
    const raw=await new Promise((resolve,reject)=>{const transaction=db.transaction(store,'readonly');const request=transaction.objectStore(store).getAll();request.onsuccess=()=>resolve(request.result||[]);request.onerror=()=>reject(request.error);transaction.onerror=()=>reject(transaction.error);});
    const legacy=raw.filter(item=>item&&item.__encrypted!==1&&item.__encrypted!==2);
    if(!legacy.length)continue;
    const encrypted=await Promise.all(legacy.map(item=>encryptRecord(store,item)));
    await new Promise((resolve,reject)=>{const transaction=db.transaction(store,'readwrite');encrypted.forEach(item=>transaction.objectStore(store).put(item));transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||new Error('Verschlüsselungsmigration abgebrochen.'));});
  }
  const profileRecord=await new Promise((resolve,reject)=>{const transaction=db.transaction('profile','readonly');const request=transaction.objectStore('profile').get('personal');request.onsuccess=()=>resolve(request.result||null);request.onerror=()=>reject(request.error);transaction.onerror=()=>reject(transaction.error);});
  if(profileRecord&&profileRecord.__encrypted!==1&&profileRecord.__encrypted!==2){
    const encrypted=await encryptRecord('profile',{key:'personal',value:profileRecord.value});
    await new Promise((resolve,reject)=>{const transaction=db.transaction('profile','readwrite');transaction.objectStore('profile').put(encrypted);transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||new Error('Profilverschlüsselung abgebrochen.'));});
  }
}
// Reads a whole store in one read-only transaction and decrypts the records of encrypted stores.
function getAll(store){
  return new Promise((resolve,reject)=>{
    let transaction;
    let request;
    let result;
    let requestSucceeded=false;
    let settled=false;
    const fail=error=>{
      if(settled)return;
      settled=true;
      reject(error||new Error('Daten konnten nicht gelesen werden.'));
    };
    try{
      transaction=db.transaction(store,'readonly');
      request=transaction.objectStore(store).getAll();
    }catch(error){
      fail(error);
      return;
    }
    request.onsuccess=()=>{
      requestSucceeded=true;
      result=request.result;
    };
    request.onerror=()=>fail(request.error||new Error('Lesen fehlgeschlagen.'));
    transaction.oncomplete=()=>{
      if(settled)return;
      if(!requestSucceeded){
        fail(new Error('Lesetransaktion wurde ohne erfolgreiches Ergebnis abgeschlossen.'));
        return;
      }
      settled=true;
      // NOTE: 'settled' is already true here, so fail() would be ignored and the promise would hang forever
      // when a record cannot be decrypted. Call reject() directly instead.
      (async()=>{try{resolve(ENCRYPTED_STORES.has(store)?await Promise.all(result.map(item=>decryptRecord(store,item))):result);}catch(error){reject(error);}})();
    };
    transaction.onerror=()=>fail(transaction.error||request.error||new Error('Lesetransaktion fehlgeschlagen.'));
    transaction.onabort=()=>fail(transaction.error||request.error||new Error('Lesetransaktion wurde abgebrochen.'));
  });
}
async function put(store,value){const stored=ENCRYPTED_STORES.has(store)?await encryptRecord(store,value):value;return new Promise((resolve,reject)=>{const transaction=db.transaction(store,'readwrite');transaction.objectStore(store).put(stored);transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error||new Error('Speichervorgang fehlgeschlagen.'));transaction.onabort=()=>reject(transaction.error||new Error('Speichervorgang wurde abgebrochen.'));});}
// "Delete all data": the intentional-clear marker lets the next startup tell this apart from data loss.
$('#deleteAllData').addEventListener('click',async()=>{
  const warning='Alle Tagebucheinträge, Medikamente, Krankheiten und Ereignisse werden dauerhaft gelöscht. Diese Aktion kann nicht rückgängig gemacht werden. Möchtest du wirklich alle Daten löschen?';
  if(!confirm(warning))return;
  try{
    await flushAutoSave();
    clearTimeout(internalBackupTimer);
    localStorage.setItem(INTENTIONAL_CLEAR_KEY,'1');
    await runMainDatabaseMutation(()=>new Promise((resolve,reject)=>{
      const transaction=db.transaction(['entries','meds','conditions','events'],'readwrite');
      transaction.oncomplete=resolve;
      transaction.onerror=()=>reject(transaction.error||new Error('Datenbankfehler.'));
      transaction.onabort=()=>reject(transaction.error||new Error('Löschen abgebrochen.'));
      ['entries','meds','conditions','events'].forEach(store=>transaction.objectStore(store).clear());
    }));
    entries={};meds={list:[]};conditions=[];events=[];
    setEntryDateToToday();fill($('#date').value);render();renderMeds();renderConditions();renderEvents();
    scheduleInternalBackup();
    $('#deleteStatus').textContent='Alle persönlichen Daten wurden gelöscht.';
  }catch(err){
    try{localStorage.removeItem(INTENTIONAL_CLEAR_KEY);}catch(storageError){}
    $('#deleteStatus').textContent='Löschen fehlgeschlagen: '+err.message;
  }
});
const profileFields=['profileName','profileAddress','profilePhone','profileEmail','profileBirthDate','profileEmergencyName','profileEmergencyPhone','profileInsurance','profileInsuranceNumber','profileDoctors'];
async function readProfile(){const data=await readStoredValue('profile','personal');return data&&typeof data==='object'&&!Array.isArray(data)?data:{};}
async function saveProfileData(data){await runMainDatabaseMutation(()=>writeStoredValue('profile','personal',data));scheduleInternalBackup();}
async function loadProfile(){const data=await readProfile();profileFields.forEach(id=>{const field=document.getElementById(id);if(field)field.value=typeof data[id]==='string'?data[id]:'';});updateEmergencyCallLink();}
function collectProfile(){const data={};profileFields.forEach(id=>{data[id]=document.getElementById(id).value.trim();});return data;}
function updateEmergencyCallLink(){const phone=document.getElementById('profileEmergencyPhone').value.trim();const link=document.getElementById('profileEmergencyCall');link.textContent='Notfallkontakt anrufen';if(phone){link.href='tel:'+phone.replace(/[^+\d]/g,'');link.classList.remove('hidden','disabled');link.setAttribute('aria-disabled','false');}else{link.removeAttribute('href');link.classList.remove('hidden');link.classList.add('disabled');link.setAttribute('aria-disabled','true');}}
let profileSaveTimer=null;
profileFields.forEach(id=>{
  const field=document.getElementById(id);
  const runSave=async()=>{
    try{
      await saveProfileData(collectProfile());
      if(id==='profileEmergencyPhone')updateEmergencyCallLink();
      document.getElementById('profileStatus').textContent='Automatisch gespeichert.';
    }catch(error){
      document.getElementById('profileStatus').textContent='Speichern fehlgeschlagen: '+error.message;
    }
  };
  field.addEventListener('input',()=>{
    clearTimeout(profileSaveTimer);
    profileSaveTimer=setTimeout(runSave,1200);
  });
  field.addEventListener('change',()=>{
    clearTimeout(profileSaveTimer);
    runSave();
  });
});
document.getElementById('saveProfile').addEventListener('click',async()=>{const data=collectProfile();if(!data.profileName){document.getElementById('profileName').reportValidity();document.getElementById('profileStatus').textContent='Bitte den Namen eintragen.';return;}try{await saveProfileData(data);document.getElementById('profileStatus').textContent='Meine Daten gespeichert.';}catch(error){document.getElementById('profileStatus').textContent='Speichern fehlgeschlagen: '+error.message;}});
updateEmergencyCallLink();
// Builds the 1-10 button rows for mood, drive and joy; clicking the selected number again clears it.
function buildRatings(){fields.forEach(([key,label,hint])=>{const wrap=document.createElement('div');wrap.className='field';wrap.innerHTML=`<div class="rating-heading"><h1>${label}</h1><span class="hint">${hint}</span></div><div class="rating" data-key="${key}"></div>`;for(let i=1;i<=10;i++){const b=document.createElement('button');b.type='button';b.textContent=i;b.className='rating-number';b.setAttribute('aria-pressed','false');b.onclick=async()=>{current[key]=current[key]===i?null:i;paintRatings();await saveEntryNow();};wrap.querySelector('.rating').append(b);}$('#ratings').append(wrap);});}
// Syncs the pressed state of the rating buttons with the values in "current".
function paintRatings(){document.querySelectorAll('.rating').forEach(r=>r.querySelectorAll('button.rating-number').forEach((b,i)=>{b.setAttribute('aria-pressed','false');b.classList.remove('rating-number-selected');const value=current[r.dataset.key];const selected=typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=10&&value===i+1;if(selected){b.setAttribute('aria-pressed','true');b.classList.add('rating-number-selected');}}));}
// As-needed medication toggle ('ja' / 'nein' / null); the details field is only shown for 'ja'.
function setAsNeededMedication(v){current.asNeededMedication=v;$('#needMedication').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.value===v?'true':'false'));$('#needMedicationDetails').classList.toggle('hidden',v!=='ja');}
$('#needMedication').querySelectorAll('button').forEach(b=>b.onclick=()=>{setAsNeededMedication(current.asNeededMedication===b.dataset.value?null:b.dataset.value);scheduleAutoSave();});
// --- Feeling categories: user-editable checkbox lists (negative / positive) in the diary ---
const DEFAULT_FEELING_CATEGORIES={negative:['Traurigkeit','Hilflosigkeit','Einsamkeit'],positive:['Freude','Zuversicht','Verbundenheit']};
let feelingCategories={negative:[...DEFAULT_FEELING_CATEGORIES.negative],positive:[...DEFAULT_FEELING_CATEGORIES.positive]};
// Trims, de-duplicates and validates stored categories; falls back to the defaults for invalid data.
function normalizeFeelingCategories(value){
  const clean=list=>Array.isArray(list)?[...new Set(list.filter(item=>typeof item==='string').map(item=>item.trim()).filter(Boolean))]:null;
  const negative=clean(value?.negative),positive=clean(value?.positive);
  return negative&&positive?{negative,positive}:{negative:[...DEFAULT_FEELING_CATEGORIES.negative],positive:[...DEFAULT_FEELING_CATEGORIES.positive]};
}
async function persistFeelingCategories(){
  await runMainDatabaseMutation(()=>writeStoredValue('profile','feelingCategories',feelingCategories));
  scheduleInternalBackup();
}
// Rebuilds the checkbox lists. Checkbox states are lost by this, so callers re-apply them with fill().
function renderFeelingCategories(){
  for(const [kind,id] of [['negative','negativeFeelings'],['positive','positiveFeelings']]){
    const container=$('#'+id);
    container.replaceChildren();
    feelingCategories[kind].forEach(name=>{
      const row=document.createElement('div');
      row.className='feeling-category-row';
      const checkbox=document.createElement('input');
      checkbox.type='checkbox';checkbox.value=name;checkbox.setAttribute('aria-label',name);
      const text=document.createElement('span');text.textContent=name;
      const remove=document.createElement('button');
      remove.type='button';remove.textContent='Löschen';remove.setAttribute('aria-label','Kategorie '+name+' löschen');
      remove.addEventListener('click',async()=>{
        try{
          await flushAutoSave();
          feelingCategories[kind]=feelingCategories[kind].filter(item=>item!==name);
          await persistFeelingCategories();
          renderFeelingCategories();
          fill(activeEntryDate);
        }catch(error){$('#status').textContent='Kategorie konnte nicht gelöscht werden: '+error.message;}
      });
      checkbox.addEventListener('change',scheduleAutoSave);
      row.append(checkbox,text,remove);container.append(row);
    });
  }
}
// Adds a category (case-insensitive duplicate check); the flag prevents double submits while saving.
let addingFeelingCategory=false;
async function addFeelingCategory(kind,input){
  if(addingFeelingCategory)return;
  const name=input.value.trim();
  if(!name)return;
  if(feelingCategories[kind].some(item=>item.toLocaleLowerCase('de')===name.toLocaleLowerCase('de'))){
    $('#status').textContent='Diese Kategorie gibt es bereits.';return;
  }
  addingFeelingCategory=true;
  try{
    await flushAutoSave();
    feelingCategories[kind].push(name);
    await persistFeelingCategories();
    input.value='';
    renderFeelingCategories();
    fill(activeEntryDate);
    $('#status').textContent='Kategorie hinzugefügt.';
  }catch(error){$('#status').textContent='Kategorie konnte nicht gespeichert werden: '+error.message;}
  finally{addingFeelingCategory=false;}
}
for(const [kind,id,buttonId] of [['negative','negativeOther','saveNegativeCategory'],['positive','positiveOther','savePositiveCategory']]){
  const input=$('#'+id);
  const button=$('#'+buttonId);
  button.addEventListener('click',()=>addFeelingCategory(kind,input));
  input.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();addFeelingCategory(kind,input);}});
}
// Loads the entry of a date into the diary form (empty form if there is none).
function fill(date){const e=entries[date]||{};current={mood:e.mood??null,drive:e.drive??null,joy:e.joy??null,asNeededMedication:e.asNeededMedication??'nein'};paintRatings();['negativeFeelings','positiveFeelings'].forEach(id=>{const chosen=e[id]||[];document.querySelectorAll('#'+id+' input[type=checkbox]').forEach(c=>c.checked=chosen.includes(c.value));});$('#negativeOther').value='';$('#positiveOther').value='';$('#sleep').value=e.sleep||'';$('#sys').value=e.sys??'';$('#dia').value=e.dia??'';$('#pulse').value=e.pulse??'';$('#needMedicationText').value=e.asNeededMedicationDetails||'';$('#medChanges').value=e.medChanges||'';$('#notes').value=e.notes||'';resizeDiaryNotes();setAsNeededMedication(e.asNeededMedication??'nein');}
// Grows the notes textarea to fit its content.
function resizeDiaryNotes(){const field=$('#notes');if(!field)return;field.style.height='auto';const contentHeight=field.scrollHeight;field.style.height=Math.max(contentHeight,160)+'px';}
// Number input value, or null when the field is empty.
const num=id=>$(id).value.trim()===''?null:Number($(id).value);
// --- Diary auto-save: input is saved after a short pause; autoSaveInProgress lets callers wait for a running save ---
let autoSaveTimer=null,autoSaveInProgress=Promise.resolve();
// Collects the form into an entry object. Selected feelings that no longer exist as categories are kept
// from the stored entry, so deleting a category never rewrites past diary days.
function buildEntry(){const date=activeEntryDate||$('#date').value;const selectedNeed=$('#needMedication').querySelector('button[aria-pressed="true"]');const previous=entries[date]||{};const selectedFeelings=kind=>{const selected=[...document.querySelectorAll('#'+kind+'Feelings input:checked')].map(c=>c.value);const available=feelingCategories[kind];const historical=(previous[kind+'Feelings']||[]).filter(value=>!available.includes(value));return [...new Set([...selected,...historical])];};return {date,...current,asNeededMedication:selectedNeed?.dataset.value??null,negativeFeelings:selectedFeelings('negative'),positiveFeelings:selectedFeelings('positive'),negativeOther:previous.negativeOther||'',positiveOther:previous.positiveOther||'',sleep:$('#sleep').value.trim(),sys:num('#sys'),dia:num('#dia'),pulse:num('#pulse'),asNeededMedicationDetails:$('#needMedicationText').value.trim(),medChanges:$('#medChanges').value.trim(),notes:$('#notes').value.trim(),updatedAt:Date.now()};}
// Saves the current form immediately; future dates are refused.
async function saveEntryNow(){const date=activeEntryDate||$('#date').value;if(!date){$('#status').textContent='Bitte zuerst ein Datum auswählen.';return;}if(date>localTodayISO()){$('#status').textContent='Zukünftige Tage können nicht gespeichert werden.';return;}const e=buildEntry();const save=async()=>{try{await runMainDatabaseMutation(()=>put('entries',e));entries[date]=e;scheduleInternalBackup();renderChart();renderBackupReminder();$('#status').textContent='Gespeichert.';}catch(err){$('#status').textContent='Speichern fehlgeschlagen: '+err.message;throw err;}};autoSaveInProgress=autoSaveInProgress.then(save,save);return autoSaveInProgress;}
// Debounced save while typing (see AUTO_SAVE_DEBOUNCE_MS in app-config.js).
function scheduleAutoSave(){if(autoSaveTimer)clearTimeout(autoSaveTimer);$('#status').textContent='Speichert …';autoSaveTimer=setTimeout(()=>{autoSaveTimer=null;saveEntryNow().catch(err=>console.error('Automatisches Speichern fehlgeschlagen',err));},APP_CONFIG.AUTO_SAVE_DEBOUNCE_MS);}
// Saves any pending input right now; call before switching date, tab or taking a snapshot.
async function flushAutoSave(){if(autoSaveTimer){clearTimeout(autoSaveTimer);autoSaveTimer=null;await saveEntryNow();}else await autoSaveInProgress;}
$('#date').onchange=async()=>{
  // Close the native date picker after a date has been selected.
  setTimeout(()=>$('#date').blur(),0);
  const requestedDate=$('#date').value;
  const todayISO=updateDiaryDateLimit();
  if(!requestedDate||requestedDate>todayISO){
    $('#date').value=activeEntryDate;
    $('#status').textContent='Zukünftige Tage können nicht ausgewählt werden.';
    return;
  }
  await flushAutoSave();
  activeEntryDate=requestedDate;
  $('#date').value=activeEntryDate;
  fill(activeEntryDate);
  $('#status').textContent='';
  updateDiaryDateNavigation();
};
window.addEventListener('pagehide',()=>{flushAutoSave().catch(err=>console.error('Speichern beim Schließen fehlgeschlagen',err));});
['sleep','sys','dia','pulse','needMedicationText','medChanges','notes'].forEach(id=>{const el=$('#'+id);el.addEventListener('input',scheduleAutoSave);el.addEventListener('change',scheduleAutoSave);});
$('#notes').addEventListener('input',resizeDiaryNotes);
$('#notes').addEventListener('focus',resizeDiaryNotes);
$('#notes').addEventListener('blur',()=>{resizeDiaryNotes();});
document.querySelectorAll('#negativeFeelings input,#positiveFeelings input').forEach(el=>el.addEventListener('change',scheduleAutoSave));
// Short text summary of an entry for the history list.
function summary(e){const a=[];if(e.mood)a.push('Stimmung '+e.mood);if(e.drive)a.push('Antrieb '+e.drive);if(e.joy)a.push('Freude '+e.joy);const b=[];if(e.sleep)b.push('Schlaf: '+e.sleep);if(e.sys!=null&&e.dia!=null)b.push('Blutdruck '+e.sys+'/'+e.dia);if(e.pulse!=null)b.push('Puls '+e.pulse);if(e.negativeFeelings?.length)b.push('Negative Gefühle: '+e.negativeFeelings.join(', '));if(e.negativeOther)b.push('Anderes negatives Gefühl: '+e.negativeOther);if(e.positiveFeelings?.length)b.push('Positive Gefühle: '+e.positiveFeelings.join(', '));if(e.positiveOther)b.push('Anderes positives Gefühl: '+e.positiveOther);if(e.asNeededMedication==='ja')b.push('Bedarfsmedikament: ja'+(e.asNeededMedicationDetails?' ('+e.asNeededMedicationDetails+')':''));if(e.asNeededMedication==='nein')b.push('Bedarfsmedikament: nein');return [...a,...b];}
function searchableEntryText(e,date){
  // Search all stored values recursively, not only the currently visible summary.
  const values=[];
  const collect=value=>{
    if(value==null)return;
    if(Array.isArray(value)){value.forEach(collect);return;}
    if(typeof value==='object'){Object.values(value).forEach(collect);return;}
    values.push(String(value));
  };
  collect(e);
  // Include the date and field labels for this diary entry.
  values.push(de(date));
  // The internally legacy-named as-needed medication field belongs to the diary entry.
  // Apply these search terms only to matching entries; do not create global placeholder matches.
  if(e.asNeededMedication!==undefined && e.asNeededMedication!==null && e.asNeededMedication!==''){
    values.push('Bedarf Bedarfsmedikament Bedarfsmedikation');
    values.push(e.asNeededMedication==='ja' || e.asNeededMedication===true ? 'ja' : e.asNeededMedication==='nein' || e.asNeededMedication===false ? 'nein' : String(e.asNeededMedication));
  }
  return values.join(' ').normalize('NFC').toLocaleLowerCase('de-DE');
}
function appendSearchHighlight(parent,text,query){if(!query){parent.textContent=text;return;}const escaped=query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),re=new RegExp(escaped,'giu');let last=0,match;while((match=re.exec(text))!==null){if(match.index>last)parent.append(document.createTextNode(text.slice(last,match.index)));const strong=document.createElement('strong');strong.className='search-hit';strong.textContent=match[0];parent.append(strong);last=match.index+match[0].length;if(!match[0].length)re.lastIndex++;}if(last<text.length)parent.append(document.createTextNode(text.slice(last)));if(!parent.childNodes.length)parent.textContent=text;}
// Renders the entry list (newest first) and applies the active search query with highlighting.
function renderEntries(){const box=$('#entries'),query=appliedEntryQuery,allKeys=Object.keys(entries).sort().reverse();box.innerHTML='';if(!query){box.className='hint';box.textContent='Gib einen Suchbegriff ein und tippe auf „Suchen“.';$('#searchCount').textContent='';return;}if(!allKeys.length){box.textContent='Noch keine Einträge vorhanden.';box.className='hint';$('#searchCount').textContent='';return;}const keys=allKeys.filter(date=>searchableEntryText(entries[date],date).includes(query));$('#searchCount').textContent=`${keys.length} Such${keys.length===1?'ergebnis':'ergebnisse'} gefunden.`;if(!keys.length){box.textContent='Keine passenden Einträge gefunden.';box.className='hint';return;}box.className='';keys.forEach(date=>{const e=entries[date],div=document.createElement('div');div.className='entry';const title=document.createElement('b');title.textContent=de(date);div.append(title);[...summary(e),e.medChanges?'Medikamente: '+e.medChanges:'',e.notes?'Notiz: '+e.notes:''].filter(Boolean).forEach(t=>{const p=document.createElement('p');appendSearchHighlight(p,t,query);div.append(p);});box.append(div);});}
// While a search is active: lists the matching days that have a mood rating as expandable details.
function renderMoodDays(){
  const box=$('#moodDays');
  const section=$('#moodDaysSection');
  box.innerHTML='';
  if(!appliedEntryQuery){section.classList.add('hidden');return;}
  section.classList.remove('hidden');
  const keys=Object.keys(entries).filter(date=>entries[date]&&entries[date].mood!=null&&entries[date].mood!==''&&Number.isFinite(Number(entries[date].mood))&&searchableEntryText(entries[date],date).includes(appliedEntryQuery)).sort().reverse();
  if(!keys.length){const empty=document.createElement('p');empty.className='mood-empty';empty.textContent='Noch keine Ergebnisse vorhanden.';box.append(empty);return;}
  keys.forEach(date=>{
    const e=entries[date],value=Number(e.mood),details=document.createElement('details');
    details.className='mood-day';
    details.open=true;
    const summaryEl=document.createElement('summary'),dot=document.createElement('span'),dateEl=document.createElement('span'),valueEl=document.createElement('span');
    dot.className='mood-dot'+(value<=3?' bad':value>=7?' good':'');
    dateEl.className='mood-day-date';dateEl.textContent=de(date);
    valueEl.className='mood-day-value';valueEl.textContent='Stimmung '+value+'/10';
    summaryEl.append(dot,dateEl,valueEl);details.append(summaryEl);
    const content=document.createElement('div');content.className='mood-day-content';
    const lines=[
      e.mood!=null?'Stimmung: '+e.mood+'/10':'',
      e.drive!=null?'Antrieb: '+e.drive+'/10':'',
      e.joy!=null?'Freude: '+e.joy+'/10':'',
      e.negativeFeelings?.length?'Negative Gefühle: '+e.negativeFeelings.join(', '):'',
      e.negativeOther?'Anderes negatives Gefühl: '+e.negativeOther:'',
      e.positiveFeelings?.length?'Positive Gefühle: '+e.positiveFeelings.join(', '):'',
      e.positiveOther?'Anderes positives Gefühl: '+e.positiveOther:'',
      e.sleep?'Schlaf: '+e.sleep:'',
      e.sys!==undefined&&e.sys!==''&&e.dia!==undefined&&e.dia!==''?'Blutdruck: '+e.sys+'/'+e.dia:'',
      e.pulse!==undefined&&e.pulse!==''?'Puls: '+e.pulse:'',
      e.medChanges?'Medikamente und Änderungen: '+e.medChanges:'',
      e.asNeededMedication==='ja'?'Bedarfsmedikament: Ja'+(e.asNeededMedicationDetails?' ('+e.asNeededMedicationDetails+')':''):'',
      e.asNeededMedication==='nein'?'Bedarfsmedikament: Nein':'',
      e.notes?'Notizen: '+e.notes:''
    ].filter(Boolean);
    if(lines.length){lines.forEach(line=>{const p=document.createElement('p');p.textContent=line;content.append(p);});}
    else{const p=document.createElement('p');p.textContent='Für diesen Tag sind keine weiteren Angaben gespeichert.';content.append(p);}
    details.append(content);box.append(details);
  });
}
// Line chart of the last 30 entries (mood, drive, joy, optional as-needed medication) drawn as inline SVG.
function renderChart(){
  const keys=Object.keys(entries).sort().slice(-30),box=$('#chart');
  if(keys.length<2){box.textContent='Ab zwei Einträgen erscheint hier der Verlauf.';return;}
  const W=340,H=170,P=26,ns='http://www.w3.org/2000/svg';
  const x=i=>P+i*(W-2*P)/(keys.length-1),y=v=>H-P-8-(v-1)/9*(H-P-8-P);
  const el=(tag,attrs={})=>{const node=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));return node;};
  const svg=el('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':'Verlauf Stimmung, Antrieb, Freude und Bedarfsmedikament'});
  [1,5,10].forEach(v=>{
    svg.append(el('line',{x1:P,x2:W-P,y1:y(v),y2:y(v),stroke:'var(--line)'}));
    const t=el('text',{x:2,y:y(v)+4,fill:'var(--mute)','font-size':11});t.textContent=String(v);svg.append(t);
  });
  [['mood','#2b6b8a'],['drive','#b4711a'],['joy','#8a4f9e']].forEach(([k,c])=>{
    let d='',pen=false;
    keys.forEach((date,i)=>{const v=entries[date][k];if(v){d+=(pen?'L':'M')+x(i)+' '+y(v)+' ';pen=true;}else pen=false;});
    if(d)svg.append(el('path',{d,fill:'none',stroke:c,'stroke-width':2.5}));
  });
  if($('#showNeedMedication').checked){
    keys.forEach((date,i)=>{
      if(entries[date].asNeededMedication==='ja'){
        svg.append(el('line',{x1:x(i),x2:x(i),y1:H-P+1,y2:H-P+9,stroke:'#c04444','stroke-width':2}));
        svg.append(el('circle',{cx:x(i),cy:H-P+9,r:3.5,fill:'#c04444'}));
      }
    });
  }
  box.replaceChildren(svg);
}
// --- Medications ---
// Renders the medication list with dose history and the dose-change / edit / delete actions.
function renderMeds(){
  const box=$('#medList');box.innerHTML='';
  if(!meds.list.length){box.textContent='Noch keine Medikamente eingetragen.';box.className='hint';return;}
  box.className='';
  meds.list.forEach((m,i)=>{
    const stopped=m.status==='stopped';
    const d=document.createElement('div');d.className='entry'+(stopped?' med-stopped':'');
    const b=document.createElement('b');b.textContent=m.name;d.append(b);
    const state=document.createElement('span');state.className='med-state';state.textContent=stopped?'Abgesetzt':'Aktiv';d.append(state);
    const details=[m.dose,m.times,m.startDate?'Beginn: '+de(m.startDate):'',stopped&&m.stopDate?'Abgesetzt am: '+de(m.stopDate):'',m.note].filter(Boolean).join(' · ');
    const p=document.createElement('p');p.textContent=details;d.append(p);
    if(m.doseHistory?.length){
      const history=document.createElement('ul');history.className='dose-history';
      [...m.doseHistory].reverse().forEach(change=>{
        const li=document.createElement('li');
        li.textContent=de(change.date)+': '+(change.from||'?')+' → '+change.dose;
        history.append(li);
      });
      d.append(history);
    }
    const a=document.createElement('div');a.className='actions';
    if(!stopped){
      const doseButton=document.createElement('button');doseButton.type='button';doseButton.className='small';doseButton.textContent='Dosis ändern';
      doseButton.onclick=()=>{
        if(d.querySelector('.dose-change-form')){d.querySelector('.dose-change-form').remove();return;}
        d.insertBefore(buildDoseChangeForm(i),a);
        d.querySelector('.dose-change-form input').focus();
      };
      a.append(doseButton);
      if(m.doseHistory?.length){
        const undo=document.createElement('button');undo.type='button';undo.className='small secondary';undo.textContent='Letzte Dosisänderung zurücknehmen';
        undo.onclick=async()=>{
          if(!confirm('Letzte Dosisänderung wirklich zurücknehmen?'))return;
          const next=rebuildDoseHistory({...m,doseHistory:m.doseHistory.slice(0,-1)});
          await saveMeds(meds.list.map((item,idx)=>idx===i?next:item));
          renderMeds();
        };
        a.append(undo);
      }
    }
    if(!stopped){
      const e=document.createElement('button');e.type='button';e.className='small';e.textContent='Bearbeiten';
      e.onclick=()=>{
        editingMed=i;$('#medName').value=m.name;$('#medDose').value=m.dose;$('#medTimes').value=m.times;
        $('#medStart').value=normalizeMedStart(m.startDate||'');medStartDraft=$('#medStart').value;
        $('#medStatusSelect').value='active';$('#medStopDate').value='';
        $('#medStopDateField').classList.add('hidden');
        $('#medNote').value=m.note;$('#meds h2').textContent='Medikament ändern';
        $('#medName').scrollIntoView({behavior:'smooth',block:'center'});
        window.setTimeout(()=>$('#medName').focus({preventScroll:true}),350);
      };
      a.append(e);
    }
    const del=document.createElement('button');del.type='button';del.className='small button-red';del.textContent='Löschen';
    del.onclick=async()=>{if(confirm('Medikament wirklich löschen?')){const next=meds.list.filter((_,idx)=>idx!==i);await saveMeds(next);renderMeds();}};
    a.append(del);d.append(a);box.append(d);
  });
}
// Dose changes are kept as a dated history; the current dose is always the latest entry.
function normalizeDoseHistory(list){
  if(!Array.isArray(list))return [];
  return list
    .filter(item=>item&&typeof item.dose==='string'&&item.dose.trim()&&normalizeMedStart(item.date))
    .map((item,index)=>({date:item.date,dose:item.dose.trim(),from:typeof item.from==='string'?item.from.trim():'',index}))
    .sort((x,y)=>x.date.localeCompare(y.date)||x.index-y.index)
    .map(({date,dose,from})=>({date,dose,from}));
}
// Sorts the history by date, rebuilds each "from" value and derives the current dose from the latest change.
function rebuildDoseHistory(m){
  const history=normalizeDoseHistory(m.doseHistory);
  let previous=m.startDose||'';
  history.forEach(change=>{change.from=previous;previous=change.dose;});
  return {...m,doseHistory:history,dose:history.length?history[history.length-1].dose:(m.startDose??m.dose),startDose:history.length?m.startDose||'':''};
}
// Inline form below a medication to record a new dose and the date it applies from.
function buildDoseChangeForm(index){
  const form=document.createElement('div');form.className='dose-change-form';
  const doseLabel=document.createElement('label');doseLabel.textContent='Neue Dosis';
  const doseInput=document.createElement('input');doseInput.type='text';doseInput.placeholder='z. B. 50 mg';doseInput.setAttribute('aria-label','Neue Dosis');
  const dateLabel=document.createElement('label');dateLabel.textContent='Ab Datum';
  const dateInput=document.createElement('input');dateInput.type='date';dateInput.value=updateDiaryDateLimit();dateInput.setAttribute('aria-label','Datum der Dosisänderung');
  const status=document.createElement('p');status.className='app-status';status.setAttribute('role','status');
  const actions=document.createElement('div');actions.className='actions';
  const save=document.createElement('button');save.type='button';save.className='small primary';save.textContent='Dosisänderung speichern';
  const cancel=document.createElement('button');cancel.type='button';cancel.className='small secondary';cancel.textContent='Abbrechen';
  cancel.onclick=()=>form.remove();
  save.onclick=async()=>{
    const m=meds.list[index];
    const dose=doseInput.value.trim();
    const date=normalizeMedStart(dateInput.value);
    if(!dose){status.textContent='Bitte die neue Dosis eintragen.';doseInput.focus();return;}
    if(!date){status.textContent='Bitte ein Datum eintragen.';dateInput.focus();return;}
    if(dose===m.dose){status.textContent='Diese Dosis ist bereits eingetragen.';return;}
    const next=rebuildDoseHistory({...m,startDose:m.doseHistory?.length?m.startDose:m.dose,doseHistory:[...(m.doseHistory||[]),{date,dose}]});
    try{
      await saveMeds(meds.list.map((item,idx)=>idx===index?next:item));
      renderMeds();
    }catch(error){status.textContent='Dosisänderung konnte nicht gespeichert werden: '+error.message;}
  };
  actions.append(save,cancel);
  form.append(doseLabel,doseInput,dateLabel,dateInput,status,actions);
  return form;
}
function normalizeMedication(m){
  return {...m,
    startDate:normalizeMedStart(m.startDate||''),
    status:m.status==='stopped'?'stopped':'active',
    stopDate:m.status==='stopped'?normalizeMedStart(m.stopDate||''):'',
    doseHistory:normalizeDoseHistory(m.doseHistory)
  };
}
// Replaces the whole "meds" store with the given list in one transaction (the list is small).
async function saveMeds(nextList){
  const sourceList=Array.isArray(nextList)?nextList:meds.list;
  const normalizedList=sourceList.map(normalizeMedication);
  const saved=normalizedList.map(m=>({...m}));
  const encryptedItems=await Promise.all(saved.map(item=>encryptRecord('meds',item)));
  await runMainDatabaseMutation(()=>new Promise((resolve,reject)=>{
    const transaction=db.transaction(['meds'],'readwrite');
    transaction.objectStore('meds').clear();
    encryptedItems.forEach(item=>transaction.objectStore('meds').put(item));
    transaction.oncomplete=resolve;
    transaction.onerror=()=>reject(transaction.error||new Error('Medikamente konnten nicht gespeichert werden.'));
    transaction.onabort=()=>reject(transaction.error||new Error('Speichern der Medikamente wurde abgebrochen.'));
  }));
  meds.list=normalizedList;
  scheduleInternalBackup();
  renderBackupReminder();
}
$('#medStatusSelect').addEventListener('change',()=>{
  const stopped=$('#medStatusSelect').value==='stopped';
  $('#medStopDateField').classList.toggle('hidden',!stopped);
  if(!stopped)$('#medStopDate').value='';
});
$('#saveMed').onclick=async()=>{
  const name=$('#medName').value.trim();
  if(!name){$('#medStatus').textContent='Bitte einen Namen eintragen.';return;}
  const status=$('#medStatusSelect').value;
  const stopDate=normalizeMedStart($('#medStopDate').value);
  if(status==='stopped'&&!stopDate){$('#medStatus').textContent='Bitte das Absetzdatum eintragen.';$('#medStopDate').focus();return;}
  const previous=editingMed===null?null:meds.list[editingMed];
  const m={
    id:previous?previous.id:crypto.randomUUID(),
    name,dose:$('#medDose').value.trim(),times:$('#medTimes').value.trim(),
    startDate:normalizeMedStart($('#medStart').value)||medStartDraft,
    status,stopDate,note:$('#medNote').value.trim(),
    startDose:previous?.startDose||'',doseHistory:previous?.doseHistory||[]
  };
  // A manual dose edit on a med with history corrects the latest dose instead of breaking the history.
  if(m.doseHistory.length&&m.dose!==previous.dose)m.doseHistory=m.doseHistory.map((c,idx,all)=>idx===all.length-1?{...c,dose:m.dose}:c);
  if(editingMed===null)meds.list.push(m);else meds.list[editingMed]=m;
  editingMed=null;await saveMeds();
  ['#medName','#medDose','#medTimes','#medStart','#medStopDate','#medNote'].forEach(sel=>$(sel).value='');
  medStartDraft='';$('#medStatusSelect').value='active';$('#medStopDateField').classList.add('hidden');
  $('#meds h2').textContent='Medikament hinzufügen';$('#medStatus').textContent='Gespeichert.';renderMeds();
};
$('#searchEntries').addEventListener('click',()=>{appliedEntryQuery=$('#entrySearch').value.trim().normalize('NFC').toLocaleLowerCase('de-DE');renderEntries();renderMoodDays();$('#searchInputArea').classList.toggle('is-hidden',Boolean(appliedEntryQuery));});
$('#entrySearch').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();$('#searchEntries').click();}});
$('#clearEntrySearch').addEventListener('click',()=>{$('#entrySearch').value='';appliedEntryQuery='';$('#searchInputArea').classList.remove('is-hidden');renderEntries();renderMoodDays();$('#searchCount').textContent='';$('#entrySearch').focus();});
$('#showNeedMedication').addEventListener('change',renderChart);
function render(){renderEntries();renderMoodDays();renderChart();}
// Reads all stores in ONE read transaction (consistent snapshot) and builds the version-3 backup object.
async function exportBackup(){
  const snapshot=await new Promise((resolve,reject)=>{
    const transaction=db.transaction(['entries','meds','conditions','events'],'readonly');
    const result={entries:[],medications:[],conditions:[],events:[]};
    const fail=error=>reject(error||new Error('Datenbestand konnte nicht konsistent gelesen werden.'));
    [['entries','entries'],['meds','medications'],['conditions','conditions'],['events','events']].forEach(([storeName,resultKey])=>{
      const request=transaction.objectStore(storeName).getAll();
      request.onsuccess=()=>{result[resultKey]=request.result||[];};
      request.onerror=()=>fail(request.error);
    });
    transaction.oncomplete=()=>resolve(result);
    transaction.onerror=()=>fail(transaction.error);
    transaction.onabort=()=>fail(transaction.error||new Error('Lesetransaktion wurde abgebrochen.'));
  });
  for(const [storeName,resultKey] of [['entries','entries'],['meds','medications'],['conditions','conditions'],['events','events']])snapshot[resultKey]=await Promise.all(snapshot[resultKey].map(item=>decryptRecord(storeName,item)));
  const backupEntries=snapshot.entries.map(normalizeDiaryEntryForJson);
  return {format:'gesundheitstagebuch-backup',version:3,exportedAt:new Date().toISOString(),authorName:'', // legacy field, kept (empty) so the backup format and integrity fingerprints stay compatible
    profile:await readProfile(),entries:backupEntries,medications:snapshot.medications.map(normalizeMedication),conditions:snapshot.conditions,events:snapshot.events,feelingCategories:normalizeFeelingCategories(await readStoredValue('profile','feelingCategories'))};
}
async function downloadBackupFile(json,filename){
  const blob=new Blob([json],{type:'application/json;charset=utf-8'});
  // Prefer the native iOS share sheet when it is available.
  try{
    const file=new File([blob],filename,{type:'application/json'});
    if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){
      await navigator.share({files:[file]});
      return 'shared';
    }
  }catch(error){
    if(error&&error.name==='AbortError')throw error;
    console.warn('Dateifreigabe nicht verfügbar; biete den Datei-Download an:',error);
  }
  // A second, visible tap is more reliable on iOS than a scripted download
  // after asynchronous encryption has consumed the original user activation.
  const url=URL.createObjectURL(blob);
  const oldLink=document.getElementById('backupDownloadLink');
  if(oldLink){
    const oldUrl=oldLink.dataset.objectUrl;
    oldLink.remove();
    if(oldUrl)URL.revokeObjectURL(oldUrl);
  }
  const link=document.createElement('a');
  link.id='backupDownloadLink';
  link.className='primary';
  link.href=url;
  link.download=filename;
  link.rel='noopener';
  link.textContent='JSON-Datei jetzt speichern';
  link.style.display='inline-flex';
  link.style.alignItems='center';
  link.style.textDecoration='none';
  link.dataset.objectUrl=url;
  document.querySelector('.backup').appendChild(link);
  return 'link';
}
// Export flow: flush input, snapshot, encrypt with the data key, then hand the file to the user.
async function performBackupExport(){
  await flushAutoSave();
  await mainDatabaseMutationQueue;
  const backup=await exportBackup();
  if(!securityConfig.enabled)throw new Error('Bitte aktiviere zuerst den App-Schutz mit deinem vierstelligen PIN. Nur dann kann ein verschlüsseltes Backup erstellt werden.');
  const encryptionKey=await loadDataEncryptionKey();
  if(!encryptionKey)throw new Error('Der Verschlüsselungsschlüssel fehlt. Bitte entsperre die App einmal mit deinem PIN und versuche es erneut.');
  const encryptedBackup=await encryptBackupFile(backup,encryptionKey);
  const exportTime=new Date();
  const timestamp=iso(exportTime)+'_'+pad(exportTime.getHours())+'-'+pad(exportTime.getMinutes())+'-'+pad(exportTime.getSeconds());
  const filename=timestamp+'-Gesundheits-Log.json';
  const json=JSON.stringify(encryptedBackup,null,2);
  // Share only the JSON file on iOS; do not attach a text payload.
  const delivery=await downloadBackupFile(json,filename);
  await recordLastExport(); // remember the time for the "last export" reminder
  $('#backupStatus').textContent=delivery==='shared'
    ?'Dein JSON-Backup wurde zum Speichern bereitgestellt.'
    :'Die JSON-Datei ist fertig. Tippe jetzt auf „JSON-Datei jetzt speichern“.';
}
$('#export').onclick=async()=>{
  const button=$('#export');
  button.disabled=true;
  $('#backupStatus').textContent='Sicherung wird vorbereitet …';
  try{
    await performBackupExport();
  }catch(err){
    if(err&&err.name==='AbortError')$('#backupStatus').textContent='Speichern abgebrochen. Es wurde keine Datei gespeichert.';
    else $('#backupStatus').textContent='Export fehlgeschlagen: '+err.message+'. Bitte erneut versuchen.';
  }finally{
    button.disabled=false;
  }
};
// Pre-computes the numeric tables (steps 1-4 of the prompt) so the AI interprets exact figures instead of
// counting inside the raw JSON. Days without an entry stay "–" (unknown, not neutral).
function buildAnalysisStatistics({entries,events}){
  const byDate=new Map(entries.map(e=>[e.date,e]));
  const isNum=v=>typeof v==='number'&&Number.isFinite(v);
  const avg=list=>{const v=list.filter(isNum);return v.length?Math.round(v.reduce((a,b)=>a+b,0)/v.length*10)/10:null;};
  const fmt=v=>v===null||v===undefined||v===''?'–':String(v).replace(/\|/g,'/').replace(/\s+/g,' ');
  const shiftDate=(date,days)=>{const d=new Date(date+'T12:00:00');d.setDate(d.getDate()+days);return iso(d);};
  const moodOn=(date,offset)=>{const e=byDate.get(shiftDate(date,offset));return e&&isNum(e.mood)?e.mood:null;};
  const mondayOf=date=>{const d=new Date(date+'T12:00:00');d.setDate(d.getDate()-((d.getDay()+6)%7));return iso(d);};
  const table=(head,rows)=>[ '| '+head.join(' | ')+' |','|'+head.map(()=>'---').join('|')+'|',...rows.map(r=>'| '+r.map(fmt).join(' | ')+' |')].join('\n');
  const names=(list)=>(list||[]).join(', ');
  const eventsBefore=date=>events.filter(ev=>ev.date>=shiftDate(date,-2)&&ev.date<date).map(ev=>ev.title+' ('+ev.type+', '+ev.burden+')').join('; ');
  const sections=[];

  const weeks=new Map();
  entries.forEach(e=>{const key=mondayOf(e.date);if(!weeks.has(key))weeks.set(key,[]);weeks.get(key).push(e);});
  const weekRows=[...weeks.keys()].sort().map(key=>{const list=weeks.get(key);return [key,list.length,avg(list.map(e=>e.mood)),avg(list.map(e=>e.drive)),avg(list.map(e=>e.joy)),avg(list.map(e=>(e.negativeFeelings||[]).length))];});
  sections.push('### Tabelle 1: Verlauf pro Woche (Woche beginnt am Montag)\n\n'+table(['Woche ab','Einträge','Ø Stimmung','Ø Antrieb','Ø Freude','Ø negative Kategorien pro Tag'],weekRows));

  const scored=entries.filter(e=>isNum(e.mood)&&isNum(e.joy)).sort((a,b)=>(b.mood+b.joy)-(a.mood+a.joy)||a.date.localeCompare(b.date));
  const best=scored.slice(0,5);
  const worst=scored.slice(-5).filter(e=>!best.includes(e)).reverse();
  const dayRow=(group,e)=>[group,e.date,e.mood,e.drive,e.joy,names(e.negativeFeelings),names(e.positiveFeelings),e.sleep,eventsBefore(e.date)];
  sections.push('### Tabelle 2: Beste und schlechteste Tage (nach Stimmung + Freude)\n\n'+table(['Gruppe','Datum','Stimmung','Antrieb','Freude','Negative Kategorien','Positive Kategorien','Schlaf','Ereignisse in den 2 Tagen davor'],[...best.map(e=>dayRow('beste',e)),...worst.map(e=>dayRow('schlechteste',e))]));

  const categories=new Map();
  entries.forEach(e=>{
    [['negativeFeelings','negativ'],['positiveFeelings','positiv']].forEach(([field,kind])=>(e[field]||[]).forEach(name=>{
      const key=name+' ('+kind+')';
      if(!categories.has(key))categories.set(key,new Set());
      categories.get(key).add(e.date);
    }));
  });
  const categoryRows=[...categories.entries()].sort((a,b)=>b[1].size-a[1].size||a[0].localeCompare(b[0])).slice(0,8).map(([key,dates])=>{
    const withDay=entries.filter(e=>dates.has(e.date));
    const withoutDay=entries.filter(e=>!dates.has(e.date));
    return [key,withDay.length,withoutDay.length,avg(withDay.map(e=>e.mood)),avg(withoutDay.map(e=>e.mood)),avg(withDay.map(e=>e.drive)),avg(withoutDay.map(e=>e.drive)),avg(withDay.map(e=>e.joy)),avg(withoutDay.map(e=>e.joy))];
  });
  sections.push('### Tabelle 3: Die 8 häufigsten Kategorien, Tage mit vs. ohne die Kategorie\n\n'+table(['Kategorie','Tage mit','Tage ohne','Ø Stimmung mit','Ø Stimmung ohne','Ø Antrieb mit','Ø Antrieb ohne','Ø Freude mit','Ø Freude ohne'],categoryRows));

  const byBurden=type=>events.filter(ev=>ev.type===type).sort((a,b)=>(b.burden||0)-(a.burden||0)||a.date.localeCompare(b.date));
  const eventRows=[...byBurden('negative').slice(0,5),...byBurden('positive').slice(0,3)].map(ev=>{
    const after=[];
    for(let offset=4;offset<=14;offset++)after.push(moodOn(ev.date,offset));
    const afterValues=after.filter(isNum);
    return [ev.title,ev.date,ev.type,ev.burden,...[-3,-2,-1,0,1,2,3].map(offset=>moodOn(ev.date,offset)),avg(after)===null?null:avg(after)+' ('+afterValues.length+' Tage)'];
  });
  sections.push('### Tabelle 4: Stimmung rund um die stärksten Ereignisse (5 negative, 3 positive nach burden)\n\n'+table(['Ereignis','Datum','Typ','burden','Tag −3','Tag −2','Tag −1','Tag 0','Tag +1','Tag +2','Tag +3','Ø Tag +4 bis +14'],eventRows));
  return sections.join('\n\n');
}
$('#aiAnalysis').onclick=async()=>{
  const button=$('#aiAnalysis');
  button.disabled=true;
  $('#analysisStatus').textContent='';
  try{
    await flushAutoSave();
    await mainDatabaseMutationQueue;
    if(!securityConfig.enabled||!securityConfig.pinHash)throw new Error('Bitte entsperre zuerst Gesundheits-Log mit deiner PIN.');
    const encryptionKey=await loadDataEncryptionKey();
    if(!encryptionKey)throw new Error('Der lokale Verschlüsselungsschlüssel ist nicht verfügbar. Bitte entsperre die App erneut.');
    const backup=await exportBackup();
    const {authorName,profile,...healthData}=backup;
    // Instructions for the external AI; the JSON export is appended below it. Keep the field names in sync
    // with DIARY_ENTRY_FIELDS and the event/medication/condition objects.
    const analysisPrompt=[
      'Rolle: Analyst für persönliche Stimmungstagebücher. Keine Diagnosen, keine Bewertung von Medikamenten, Dosen oder Substanzkonsum (neutral beschreiben). Nur Zusammenhänge, keine Ursachen behaupten.',
      '',
      'DATEN: JSON-Export. entries[]: date, mood/drive/joy (1–10), negativeFeelings[], positiveFeelings[], negativeOther, positiveOther, sleep, sys/dia/pulse, asNeededMedication (+Details), medChanges, notes (Freitext). events[]: title, date, type (negative/positive), burden (0–100), text. Block "profile" ignorieren. Leere Felder sind unbekannt, nicht neutral. Alles, was du nennst, muss in den Daten stehen. Personen nur als Person A, B, C.',
      '',
      'ARBEITSWEISE: Die Tabellen 1–4 unter „Vorberechnete Tabellen“ hat die App exakt berechnet. Rechne sie nicht neu und zähle nicht selbst im JSON nach, sondern lies die Zahlen ab und deute sie. Nur was die Tabellen nicht abdecken (Schritt 5 und 6), ermittelst du selbst aus dem JSON, dann mit Liste der Daten als Beleg für jede Zahl. Gehe die Schritte der Reihe nach durch; zeige nur die Tabellen, die für deine Erkenntnisse nötig sind.',
      '',
      'SCHRITT 1 Verlauf (Tabelle 1): Beschreibe Trend und Wendepunkte (Niveauwechsel ab 2 Wochen- oder Tagespunkten) und ob Antrieb und Freude der Stimmung folgen oder von ihr abweichen.',
      'SCHRITT 2 Kontrast (Tabelle 2): Was kommt nur oder deutlich öfter bei den besten bzw. den schlechtesten Tagen vor (Kategorien, Schlaf, Ereignisse davor)? Ergänze das Kernthema des Freitexts (notes) dieser Tage aus dem JSON.',
      'SCHRITT 3 Kategorien (Tabelle 3): Vergleiche Ø mit vs. ohne Kategorie und beachte die Tageszahlen (kleine Zahlen nur vorsichtig deuten). Welche Kategorien hängen mit niedrigem Antrieb oder niedriger Freude zusammen, obwohl die Stimmung ähnlich ist?',
      'SCHRITT 4 Ereignisse (Tabelle 4): Beurteile Stärke, Dauer und Erholung nach jedem Ereignis. Passt die burden zum tatsächlichen Einbruch? Bei positiven Ereignissen: Wie lange hält die Wirkung? Fehlende Werte sind unbekannt, nicht neutral.',
      'SCHRITT 5 Freitext (selbst aus dem JSON): 6–10 wiederkehrende Themen aus notes (Auslöser, Tätigkeiten, Körper, Schlaf, Medikation/Substanzen neutral). Je Thema: Anzahl Tage, Ø mood an diesen Tagen, Wirkung am Folgetag, jeweils mit Datumsliste.',
      'SCHRITT 6 Verzögerungen (selbst aus dem JSON): Schlaf-Angabe → Antrieb am selben Tag; Ereignis oder Thema → mood am nächsten Tag; Aktivität am Abend → Schlaf oder Unruhe in der Nacht danach, jeweils mit Datumsliste.',
      '',
      'AUSGABE (Deutsch, du-Form, höchstens ca. 700 Wörter, die Tabellen nicht wiederholen):',
      'A) 3–5 Erkenntnisse. Je Erkenntnis genau: Befund (1 Satz) · Beleg (Zahlen + Daten) · Alternative Erklärung · Sicherheit (hoch/mittel/niedrig) · Was ich dazu beobachten kann.',
      'B) Überraschendes (höchstens 3): nur Nicht-Offensichtliches. Offensichtliches nur, wenn du Stärke oder Dauer beziffern kannst.',
      'C) Was die Daten nicht hergeben.',
      '',
      'VERBOTEN: Tag-für-Tag-Chronik; Häufigkeitslisten ohne Vergleichswert; Zahlen ohne Datumsbeleg; allgemeine Ratschläge. Ein Hinweis auf professionelle Hilfe höchstens als letzter Satz. Bei akuten Krisenzeichen (z. B. Suizidgedanken) stattdessen ruhig und direkt ansprechen, mit 116 123 und 112.'
    ].join('\n');
    const payload={
      format:'gesundheitslog-ai-analysis',
      version:1,
      exportedAt:healthData.exportedAt,
      entries:healthData.entries,
      medications:healthData.medications,
      conditions:healthData.conditions,
      events:healthData.events
    };
    const jsonContent=JSON.stringify(payload,null,2);
    let codeFence='```';
    while(jsonContent.includes(codeFence))codeFence+='`';
    const markdown=[
      '# Gesundheits-Log – Auftrag zur KI-Analyse',
      '',
      '## Analyseauftrag',
      '',
      analysisPrompt,
      '',
      '## Vorberechnete Tabellen',
      '',
      'Diese Tabellen hat die App exakt aus den Daten berechnet (Ø = Durchschnitt über Tage mit Eintrag, „–“ = unbekannt). Rechne sie nicht neu, sondern deute sie.',
      '',
      buildAnalysisStatistics(payload),
      '',
      '## Gesundheitsdaten',
      '',
      'Die folgenden Daten sind der vollständige JSON-Datenbestand für diese Analyse. Bitte beziehe dich auf die enthaltenen Originaldaten.',
      '',
      codeFence+'json',
      jsonContent,
      codeFence
    ].join('\n');
    const exportTime=new Date();
    const timestamp=iso(exportTime)+'_'+pad(exportTime.getHours())+'-'+pad(exportTime.getMinutes())+'-'+pad(exportTime.getSeconds());
    const filename=timestamp+'-Gesundheits-Log-KI-Analyse.md';
    const file=new File([markdown],filename,{type:'text/markdown;charset=utf-8'});
    if(!navigator.share||!navigator.canShare||!navigator.canShare({files:[file]})){
      throw new Error('Das Teilen von Markdown-Dateien wird auf diesem Gerät oder in diesem Browser nicht unterstützt.');
    }
    await navigator.share({
      title:'KI-Analyse Gesundheits-Log',
      files:[file]
    });
    $('#analysisStatus').textContent='KI-Analyse wurde an das Teilen-Menü übergeben.';
  }catch(error){
    if(error&&error.name==='AbortError')$('#analysisStatus').textContent='Teilen abgebrochen.';
    else $('#analysisStatus').textContent='KI-Analyse fehlgeschlagen: '+error.message;
  }finally{
    button.disabled=false;
  }
};
$('#importButton').onclick=()=>$('#importFile').click();
// Validates a backup completely before touching the database, then replaces all data in ONE transaction
// and verifies the result afterwards. On any error the previous data stays intact.
async function importBackupAtomically(data,{recovery=false}={}){
  if(!data||typeof data!=='object'||Array.isArray(data)||data.format!=='gesundheitstagebuch-backup'||data.version!==3||!Array.isArray(data.entries)||(!recovery&&data.entries.length===0))throw new Error('Das ist keine gültige Sicherungsdatei: Es muss mindestens ein gültiger Tagebucheintrag vorhanden sein und die Formatversion muss 3 sein.');
  for(const [field,label] of [['medications','Medikamente'],['conditions','Krankheiten'],['events','Ereignisse']]){
    if(data[field]!==undefined&&!Array.isArray(data[field]))throw new Error('Der optionale Datenbereich „'+label+'“ ist ungültig.');
  }
  if(data.authorName!==undefined&&typeof data.authorName!=='string')throw new Error('Der Name in der Sicherungsdatei ist ungültig.');
  if(data.profile!==undefined&&(!data.profile||typeof data.profile!=='object'||Array.isArray(data.profile)||Object.values(data.profile).some(value=>typeof value!=='string')))throw new Error('Die persönlichen Daten in der Sicherungsdatei sind ungültig.');
  if(data.entries.some(entry=>!entry||typeof entry!=='object'||Array.isArray(entry)))throw new Error('Die Sicherungsdatei enthält einen ungültigen Tagebucheintrag.');
  if((data.medications??[]).some(item=>!item||typeof item!=='object'||Array.isArray(item)))throw new Error('Die Sicherungsdatei enthält einen ungültigen Medikamenteneintrag.');
  if((data.conditions??[]).some(item=>!item||typeof item!=='object'||Array.isArray(item)))throw new Error('Die Sicherungsdatei enthält einen ungültigen Krankheitseintrag.');
  if((data.events??[]).some(item=>!item||typeof item!=='object'||Array.isArray(item)))throw new Error('Die Sicherungsdatei enthält einen ungültigen Ereigniseintrag.');
  const importedEntries=data.entries.map(normalizeDiaryEntryForJson);
  const importedMeds=(data.medications??[]).map(normalizeMedication);
  const importedConditions=(data.conditions??[]).map(c=>({...c,id:c.id||crypto.randomUUID()}));
  const importedEvents=(data.events??[]).map(e=>({...e,id:e.id||crypto.randomUUID()}));
  const importedFeelingCategories=normalizeFeelingCategories(data.feelingCategories);
  const importedPayload={format:'gesundheitstagebuch-backup',version:3,authorName:'',profile:data.profile&&typeof data.profile==='object'?data.profile:{},entries:importedEntries,medications:importedMeds,conditions:importedConditions,events:importedEvents,feelingCategories:importedFeelingCategories};
  if(!validateBackupData(importedPayload))throw new Error('Die Sicherungsdatei enthält unvollständige, ungültige oder doppelte Datensätze. Der bisherige Datenbestand wurde nicht verändert.');
  const stores=['entries','meds','conditions','events','profile'];
  const encryptedImport={entries:await Promise.all(importedEntries.map(item=>encryptRecord('entries',item))),meds:await Promise.all(importedMeds.map(item=>encryptRecord('meds',item))),conditions:await Promise.all(importedConditions.map(item=>encryptRecord('conditions',item))),events:await Promise.all(importedEvents.map(item=>encryptRecord('events',item))),profile:await encryptRecord('profile',{key:'personal',value:importedPayload.profile}),feeling:await encryptRecord('profile',{key:'feelingCategories',value:importedFeelingCategories})};
  await runMainDatabaseMutation(()=>new Promise((resolve,reject)=>{
    const transaction=db.transaction(stores,'readwrite');
    let operationError=null;
    const abortWithError=error=>{operationError=error||new Error('Import konnte nicht geprüft werden.');try{transaction.abort();}catch(abortError){}};
    transaction.oncomplete=resolve;
    transaction.onerror=()=>reject(operationError||transaction.error||new Error('Datenbankfehler beim Import.'));
    transaction.onabort=()=>reject(operationError||transaction.error||new Error('Import wurde abgebrochen.'));
    for(const store of stores)transaction.objectStore(store).clear();
    encryptedImport.entries.forEach(item=>transaction.objectStore('entries').put(item));
    encryptedImport.meds.forEach(item=>transaction.objectStore('meds').put(item));
    encryptedImport.conditions.forEach(item=>transaction.objectStore('conditions').put(item));
    encryptedImport.events.forEach(item=>transaction.objectStore('events').put(item));
    transaction.objectStore('profile').put(encryptedImport.profile);
    transaction.objectStore('profile').put(encryptedImport.feeling); // same transaction as everything else, so categories cannot get lost
    // (The old in-transaction verification was removed: IndexedDB commits a transaction as soon as no request is
    // pending, so awaiting WebCrypto inside it could never abort anything. The check now runs after the commit.)
  }));
  // Post-commit verification: read everything back and compare it with what was imported.
  const verifyData=await exportBackup();
  if(backupContentSignature({...verifyData,authorName:''})!==backupContentSignature({...importedPayload,authorName:''}))
    throw new Error('Der Import konnte nach dem Schreiben nicht bestätigt werden. Bitte die Sicherungsdatei erneut importieren.');
  // Update the visible application state only after the transaction has completed successfully.
  feelingCategories=importedFeelingCategories;
  renderFeelingCategories();
  entries=Object.fromEntries(importedEntries.map(item=>[item.date,item]));
  meds={list:importedMeds};conditions=importedConditions;events=importedEvents;
  await loadProfile();
  renderConditions();renderEvents();setEntryDateToToday();fill($('#date').value);render();renderMeds();
  const counts=`${importedEntries.length} Tagebucheinträge, ${importedMeds.length} Medikamente, ${importedConditions.length} Krankheiten und ${importedEvents.length} Ereignisse`;
  $('#backupStatus').textContent='Import erfolgreich: '+counts+'.';
  renderBackupReminder();
  if(!recovery&&!suppressInternalBackup)scheduleInternalBackup();
}
// Asks for the PIN in a dialog; resolves with the PIN, or null when cancelled.
function requestBackupPin(data){
  return new Promise(resolve=>{
    const dialog=$('#backupPinDialog');
    const input=$('#backupPinInput');
    const error=$('#backupPinError');
    const finish=value=>{
      dialog.classList.add('hidden');
      input.value='';
      error.textContent='';
      resolve(value);
    };
    const submit=async()=>{
      const pin=input.value;
      if(!/^\d{4}$/.test(pin)){
        error.textContent='Bitte genau vier Ziffern eingeben.';
        input.focus();
        return;
      }
      const button=$('#backupPinSubmit');
      button.disabled=true;
      error.textContent='Backup wird entschlüsselt …';
      try{
        const key=await deriveDataEncryptionKey(pin,data.salt);
        const decrypted=await decryptBackupFile(data,key);
        // Persist the recovered key when the backup uses this installation's PIN salt.
        // The same PIN and salt must always produce the same key for app data and backups.
        if(data.salt===securityConfig.pinSalt){
          await saveDataEncryptionKey(key);
        }
        finish(decrypted);
      }catch(e){
        error.textContent='PIN falsch oder Backup beschädigt. Bitte erneut versuchen.';
        input.value='';
        input.focus();
      }finally{
        button.disabled=false;
      }
    };
    $('#backupPinCancel').onclick=()=>finish(null);
    $('#backupPinSubmit').onclick=submit;
    input.oninput=()=>{input.value=input.value.replace(/[^0-9]/g,'').slice(0,4);};
    input.onkeydown=ev=>{if(ev.key==='Enter'){ev.preventDefault();submit();}if(ev.key==='Escape')finish(null);};
    dialog.classList.remove('hidden');
    input.focus();
  });
}
$('#importFile').onchange=async ev=>{
  const file=ev.target.files[0];if(!file)return;
  try{
    let data=JSON.parse(await file.text());
    if(data?.format==='gesundheitslog-encrypted-backup'){
      // Reuse the current installation key after a successful PIN or biometric unlock.
      // Reuse the saved installation key whenever it matches this backup.
      let key=await loadDataEncryptionKey();
      if(key){
        try{
          data=await decryptBackupFile(data,key);
        }catch(error){
          key=null;
        }
      }
      if(!key){
        data=await requestBackupPin(data);
        if(data===null)return;
      }
    }else if(data?.format==='gesundheitstagebuch-backup'){
      if(!confirm('Diese Sicherungsdatei ist noch unverschlüsselt. Sie wird aus Kompatibilitätsgründen importiert. Fortfahren?'))return;
    }else{
      throw new Error('Unbekanntes Sicherungsformat.');
    }
    if(!confirm('Import ersetzt die aktuell gespeicherten Tagebucheinträge, Medikamente, Krankheiten, Ereignisse und persönlichen Daten. Fortfahren?'))return;
    await importBackupAtomically(data);
  }catch(err){$('#backupStatus').textContent='Import nicht möglich: '+err.message;}
  finally{ev.target.value='';}
};

// --- Conditions and events: simple lists, each save replaces the whole store ---
function renderConditions(){
  const box=$('#conditionList');box.innerHTML='';
  if(!conditions.length){box.className='hint';box.textContent='Noch keine Krankheiten eingetragen.';return;}
  box.className='';
  conditions.forEach((c,i)=>{
    const d=document.createElement('div');d.className='entry';
    const title=document.createElement('b');title.className='condition-title entry-title';title.textContent=c.name||'Ohne Bezeichnung';d.append(title);
    if(c.since){const date=document.createElement('p');date.textContent='Seit: '+de(c.since);d.append(date);}
    if(c.note){const note=document.createElement('p');note.textContent=c.note;d.append(note);}
    const actions=document.createElement('div');actions.className='actions';
    const edit=document.createElement('button');edit.className='small button-blue';edit.type='button';edit.textContent='Bearbeiten';
    edit.onclick=()=>{editingCondition=i;$('#conditionName').value=c.name||'';$('#conditionSince').value=c.since||'';$('#conditionNote').value=c.note||'';$('#conditions h2').textContent='Krankheit bearbeiten';$('#conditionName').scrollIntoView({behavior:'smooth',block:'center'});};
    const del=document.createElement('button');del.className='small button-red';del.type='button';del.textContent='Löschen';
    del.onclick=async()=>{if(confirm('Diesen Krankheitseintrag wirklich löschen?')){const next=conditions.filter((_,idx)=>idx!==i);await saveConditions(next);renderConditions();}};
    actions.append(edit,del);d.append(actions);box.append(d);
  });
}
async function saveConditions(nextList){
  const sourceList=Array.isArray(nextList)?nextList:conditions;
  const saved=sourceList.map(c=>({...c}));
  const encryptedItems=await Promise.all(saved.map(item=>encryptRecord('conditions',item)));
  await runMainDatabaseMutation(()=>new Promise((resolve,reject)=>{
    const transaction=db.transaction(['conditions'],'readwrite');
    transaction.objectStore('conditions').clear();
    encryptedItems.forEach(item=>transaction.objectStore('conditions').put(item));
    transaction.oncomplete=resolve;
    transaction.onerror=()=>reject(transaction.error||new Error('Krankheiten konnten nicht gespeichert werden.'));
    transaction.onabort=()=>reject(transaction.error||new Error('Speichern der Krankheiten wurde abgebrochen.'));
  }));
  conditions=saved;
  scheduleInternalBackup();
  renderBackupReminder();
}
$('#saveCondition').onclick=async()=>{
  const name=$('#conditionName').value.trim();
  if(!name){$('#conditionStatus').textContent='Bitte eine Bezeichnung eintragen.';return;}
  const item={id:editingCondition===null?crypto.randomUUID():conditions[editingCondition].id,name,since:$('#conditionSince').value,note:$('#conditionNote').value.trim()};
  if(editingCondition===null)conditions.push(item);else conditions[editingCondition]=item;
  editingCondition=null;await saveConditions();renderConditions();
  $('#conditionName').value='';$('#conditionSince').value='';$('#conditionNote').value='';
  $('#conditions h2').textContent='Krankheit hinzufügen';$('#conditionStatus').textContent='Gespeichert.';
};


function renderEvents(){
  const box=$('#eventList');box.innerHTML='';
  if(!events.length){box.className='hint';box.textContent='Noch keine Ereignisse eingetragen.';return;}
  box.className='';
  events.map((item,index)=>({item,index})).sort((a,b)=>{const ad=a.item.date||'',bd=b.item.date||'';return bd.localeCompare(ad)||a.index-b.index;}).forEach(({item,index})=>{
    const d=document.createElement('div');d.className='entry';
    const title=document.createElement('b');title.className='entry-title';title.textContent=item.title||'Ereignis';d.append(title);
    const eventType=item.type==='positive'?'positive':'negative';const meta=document.createElement('div');meta.className='event-meta';if(item.date){const date=document.createElement('span');date.className='event-meta-date';date.textContent=de(item.date);meta.append(date);}const typeLabel=document.createElement('span');typeLabel.className='event-type-mark '+(eventType==='positive'?'event-positive':'event-negative');typeLabel.textContent=eventType==='positive'?'+':'−';typeLabel.setAttribute('role','img');typeLabel.setAttribute('aria-label',eventType==='positive'?'Positives Ereignis':'Negatives Ereignis');meta.append(typeLabel);d.append(meta);if(Number.isFinite(item.burden)){const burden=document.createElement('p');burden.textContent=(eventType==='positive'?'Positive Wirkung: ':'Negative Belastung: ')+item.burden+' / 100';d.append(burden);}
    if(item.text){const note=document.createElement('p');note.textContent=item.text;d.append(note);}
    const actions=document.createElement('div');actions.className='actions';
    const edit=document.createElement('button');edit.className='small button-blue';edit.type='button';edit.textContent='Bearbeiten';
    edit.onclick=()=>{editingEvent=index;$('#eventTitle').value=item.title||'';$('#eventDate').value=item.date||'';$('#eventType').value=item.type==='positive'?'positive':'negative';updateEventRatingLabel();$('#eventBurden').value=Number.isFinite(item.burden)?item.burden:0;$('#eventBurdenValue').textContent=$('#eventBurden').value+' / 100';$('#eventText').value=item.text||'';$('#events h2').textContent='Ereignis bearbeiten';$('#eventTitle').scrollIntoView({behavior:'smooth',block:'center'});};
    const del=document.createElement('button');del.className='small button-red';del.type='button';del.textContent='Löschen';
    del.onclick=async()=>{if(confirm('Dieses Ereignis wirklich löschen?')){const next=events.filter((_,idx)=>idx!==index);await saveEvents(next);renderEvents();}};
    actions.append(edit,del);d.append(actions);box.append(d);
  });
}
async function saveEvents(nextList){
  const sourceList=Array.isArray(nextList)?nextList:events;
  const saved=sourceList.map(item=>({...item}));
  const encryptedItems=await Promise.all(saved.map(item=>encryptRecord('events',item)));
  await runMainDatabaseMutation(()=>new Promise((resolve,reject)=>{
    const transaction=db.transaction(['events'],'readwrite');
    transaction.objectStore('events').clear();
    encryptedItems.forEach(item=>transaction.objectStore('events').put(item));
    transaction.oncomplete=resolve;
    transaction.onerror=()=>reject(transaction.error||new Error('Ereignisse konnten nicht gespeichert werden.'));
    transaction.onabort=()=>reject(transaction.error||new Error('Speichern der Ereignisse wurde abgebrochen.'));
  }));
  events=saved;
  scheduleInternalBackup();
  renderBackupReminder();
}
function updateEventRatingLabel(){const positive=$('#eventType').value==='positive';const labelEl=$('#eventBurdenLabel');if(labelEl)labelEl.textContent=positive?'Positive Wirkung':'Negative Belastung';const hintEl=$('#eventBurdenHint');if(hintEl)hintEl.textContent=positive?'0 = keine positive Wirkung, 100 = sehr starke positive Wirkung':'0 = keine negative Belastung, 100 = extrem hohe negative Belastung';}
$('#eventType').addEventListener('change',updateEventRatingLabel);
$('#eventBurden').addEventListener('input',()=>{$('#eventBurdenValue').textContent=$('#eventBurden').value+' / 100';});
$('#saveEvent').onclick=async()=>{
  const title=$('#eventTitle').value.trim();
  const textValue=$('#eventText').value.trim();
  const eventDate=$('#eventDate').value;
  if(!eventDate){$('#eventDate').reportValidity();$('#eventStatus').textContent='Bitte ein Datum auswählen.';return;}
  if(!title&&!textValue){$('#eventStatus').textContent='Bitte eine Bezeichnung oder Notiz eintragen.';return;}
  const item={id:editingEvent===null?crypto.randomUUID():events[editingEvent].id,title,date:eventDate,type:$('#eventType').value==='positive'?'positive':'negative',burden:Math.max(0,Math.min(100,Number($('#eventBurden').value)||0)),text:textValue};
  if(editingEvent===null)events.push(item);else events[editingEvent]=item;
  editingEvent=null;await saveEvents();renderEvents();
  $('#eventTitle').value='';$('#eventDate').value=localTodayISO();$('#eventType').value='negative';updateEventRatingLabel();$('#eventBurden').value='0';$('#eventBurdenValue').textContent='0 / 100';$('#eventText').value='';
  $('#events h2').textContent='Ereignis hinzufügen';$('#eventStatus').textContent='Gespeichert.';
};

const menuToggle=$('#menuToggle'),menuPanel=$('#menuPanel'),mainMenu=$('#mainMenu');
$('#menuLockButton').addEventListener('click',async()=>{closeMainMenu();await lockAppNow();});
menuToggle.addEventListener('click',()=>{
  const opening=menuPanel.classList.contains('hidden');
  menuPanel.classList.toggle('hidden',!opening);
  menuToggle.setAttribute('aria-expanded',opening?'true':'false');
});
function closeMainMenu(){menuPanel.classList.add('hidden');menuToggle.setAttribute('aria-expanded','false');}
// Single source of truth for switching the visible tab. Used by the menu, by the
// "restore last view" logic and by the first-time setup (it used to be copied three times).
const TAB_IDS=['diary','meds','conditions','profile','events','search','data','settings','analysis'];
function showTab(tab){
  TAB_IDS.forEach(id=>{const section=document.querySelector('[data-view="'+id+'"]');if(section)section.classList.toggle('hidden',id!==tab);});
  menuPanel.querySelectorAll('button[data-tab]').forEach(button=>{
    const active=button.dataset.tab===tab;
    if(active){
      button.setAttribute('aria-current','page');
      $('#currentSection').textContent=button.querySelector('span').textContent.trim();
    }else button.removeAttribute('aria-current');
    const check=button.querySelector('.menu-check');
    if(check)check.textContent=active?'✓':'';
  });
}
const personalDataToggle=document.getElementById('personalDataToggle');
const personalDataSubmenu=document.getElementById('personalDataSubmenu');
personalDataToggle.addEventListener('click',()=>{const opening=personalDataSubmenu.classList.contains('hidden');personalDataSubmenu.classList.toggle('hidden',!opening);personalDataToggle.setAttribute('aria-expanded',opening?'true':'false');});
menuPanel.querySelectorAll('button[data-tab]').forEach(b=>b.addEventListener('click',async()=>{
  try{await flushAutoSave();}catch(err){$('#status').textContent='Speichern fehlgeschlagen. Bitte Verbindung/App nicht schließen und erneut versuchen.';return;}
  const tab=b.dataset.tab;
  showTab(tab);
  // Persist navigation immediately, so it survives app termination before a reload event.
  storeCurrentView(tab,0);
  closeMainMenu();
  window.scrollTo({top:0,behavior:'smooth'});
}));
// The app title is a quiet shortcut to the diary, without visible link styling.
document.getElementById('appTitleHome').addEventListener('click',()=>{
  document.querySelector('#menuPanel button[data-tab="diary"]').click();
});
document.addEventListener('click',ev=>{if(!mainMenu.contains(ev.target))closeMainMenu();});
document.addEventListener('keydown',ev=>{if(ev.key==='Escape')closeMainMenu();});
// ---------- App lock (biometrics + 4-digit PIN, 15 minutes of inactivity) ----------
const SECURITY_UNLOCK_MS=APP_CONFIG.SESSION_TTL_MS; // lock after this much inactivity / time away (15 minutes)
const SECURITY_UNLOCK_KEY='gesundheitslog_last_active';
const LEGACY_UNLOCK_KEY='gesundheitslog_unlock_until';
let securityConfig={enabled:false,pinHash:null,pinSalt:null,biometric:false,credentialId:null};

// Salted hash of the PIN, used only to verify the entry; the data key is derived separately.
async function hashPin(pin,saltB64){
  const enc=new TextEncoder();
  let salt;
  if(saltB64){
    salt=Uint8Array.from(atob(saltB64),c=>c.charCodeAt(0));
  }else{
    salt=crypto.getRandomValues(new Uint8Array(16));
  }
  const keyMaterial=await crypto.subtle.importKey('raw',enc.encode(pin),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:120000,hash:'SHA-256'},keyMaterial,256);
  const hash=btoa(String.fromCharCode(...new Uint8Array(bits)));
  const saltOut=btoa(String.fromCharCode(...salt));
  return {hash,salt:saltOut};
}

// Derive the database encryption key from the PIN and its random per-installation salt.
const DATA_ENCRYPTION_ITERATIONS=310000;
async function deriveDataEncryptionKey(pin,saltB64){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey(
    {name:'PBKDF2',salt:base64ToBytes(saltB64),iterations:DATA_ENCRYPTION_ITERATIONS,hash:'SHA-256'},
    material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']
  );
}
async function saveDataEncryptionKey(key){
  await writeStoredValue('appState','dataEncryptionKey',key);
  await writeStoredValue('appState','dataEncryptionKeyVersion',2);
  HEALTH_DATA_KEY_PROMISE=Promise.resolve(key);
  HEALTH_DATA_KEY_VERSION=2;
}
// Decrypt one stored record for re-encryption. A record that is already v2 is normally readable with the
// currently loaded key; if not (an earlier run was interrupted), try the freshly derived key as well.
async function decryptForMigration(store,record,newKey){
  try{return await decryptRecord(store,record);}
  catch(error){
    if(!record||record.__encrypted!==2)throw error;
    const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:base64ToBytes(record.iv)},newKey,base64ToBytes(record.ciphertext));
    return JSON.parse(new TextDecoder().decode(plaintext));
  }
}
// Re-encrypts ALL protected records with the PIN-derived key and stores the new key (and, when given,
// the security config) in ONE IndexedDB transaction. Before this fix the records, the key and the config
// were written in separate steps: if the app was closed in between (for example while the Face ID prompt
// was open) the key was overwritten but some records were not converted, which made the data unreadable.
async function activatePinEncryption(pin,salt,securityRecord=null){
  await flushAutoSave();
  await mainDatabaseMutationQueue;
  const key=await deriveDataEncryptionKey(pin,salt);
  return runMainDatabaseMutation(async()=>{
    const stores=['entries','meds','conditions','events','profile']; // 'profile' includes ALL its records (e.g. feelingCategories)
    const prepared={};
    for(const store of stores){
      const raw=await new Promise((resolve,reject)=>{const t=db.transaction(store,'readonly');const req=t.objectStore(store).getAll();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);t.onerror=()=>reject(t.error);});
      prepared[store]=[];
      for(const record of raw){
        const plain=await decryptForMigration(store,record,key);
        prepared[store].push(await encryptRecord(store,plain,key));
      }
    }
    // Nothing has been written so far; now commit everything at once (all stores or nothing).
    await new Promise((resolve,reject)=>{
      const t=db.transaction([...stores,'appState'],'readwrite');
      for(const store of stores)prepared[store].forEach(item=>t.objectStore(store).put(item));
      const app=t.objectStore('appState');
      app.put({key:'dataEncryptionKey',value:key});
      app.put({key:'dataEncryptionKeyVersion',value:2});
      if(securityRecord)app.put({key:'security',value:securityRecord});
      t.oncomplete=resolve;
      t.onerror=()=>reject(t.error||new Error('Datenmigration fehlgeschlagen.'));
      t.onabort=()=>reject(t.error||new Error('Datenmigration abgebrochen.'));
    });
    HEALTH_DATA_KEY_PROMISE=Promise.resolve(key);
    HEALTH_DATA_KEY_VERSION=2;
  }).then(async()=>{
    // Re-seal the internal snapshot with the new key right away. Snapshots sealed with the OLD key can no
    // longer be read and would otherwise trigger the integrity dialog at the next start.
    try{await flushInternalBackup();}
    catch(error){console.warn('Interne Sicherung nach Schlüsselwechsel verschoben:',error);scheduleInternalBackup();}
  });
}
async function loadDataEncryptionKey(){
  const key=await readStoredValue('appState','dataEncryptionKey');
  return key&&key.type==='secret'&&key.algorithm?.name==='AES-GCM'?key:null;
}
function bytesToBase64(bytes){
  let binary='';
  for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(binary);
}
function base64ToBytes(value){
  return Uint8Array.from(atob(value),character=>character.charCodeAt(0));
}
async function encryptBackupFile(data,key){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const plaintext=new TextEncoder().encode(JSON.stringify(data));
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plaintext);
  return {
    format:'gesundheitslog-encrypted-backup',
    version:1,
    algorithm:'AES-256-GCM',
    kdf:'PBKDF2-SHA-256',
    iterations:DATA_ENCRYPTION_ITERATIONS,
    salt:securityConfig.pinSalt,
    iv:bytesToBase64(iv),
    ciphertext:bytesToBase64(new Uint8Array(ciphertext))
  };
}
async function decryptBackupFile(data,key){
  if(!data||data.format!=='gesundheitslog-encrypted-backup'||data.version!==1||
     data.algorithm!=='AES-256-GCM'||data.kdf!=='PBKDF2-SHA-256'||
     typeof data.salt!=='string'||
     typeof data.iv!=='string'||typeof data.ciphertext!=='string'){
    throw new Error('Das ist keine unterstützte verschlüsselte Sicherungsdatei.');
  }
  try{
    const plaintext=await crypto.subtle.decrypt(
      {name:'AES-GCM',iv:base64ToBytes(data.iv)},key,base64ToBytes(data.ciphertext)
    );
    return JSON.parse(new TextDecoder().decode(plaintext));
  }catch(error){
    throw new Error('PIN falsch oder Sicherungsdatei beschädigt.');
  }
}

// Reads the lock settings (PIN hash, salt, biometric credential) from the profile store.
async function loadSecurityConfig(){
  try{
    const raw=await readStoredValue('appState','security');
    if(raw&&typeof raw==='object'){
      securityConfig={
        enabled:!!raw.enabled,
        pinHash:typeof raw.pinHash==='string'?raw.pinHash:null,
        pinSalt:typeof raw.pinSalt==='string'?raw.pinSalt:null,
        biometric:!!raw.biometric,
        credentialId:typeof raw.credentialId==='string'?raw.credentialId:null
      };
    }
  }catch(e){console.warn('Security-Config konnte nicht geladen werden',e);}
}

async function saveSecurityConfig(){
  await writeStoredValue('appState','security',{
    enabled:securityConfig.enabled,
    pinHash:securityConfig.pinHash,
    pinSalt:securityConfig.pinSalt,
    biometric:securityConfig.biometric,
    credentialId:securityConfig.credentialId
  });
}

// True while the last recorded activity is younger than SECURITY_UNLOCK_MS.
function isUnlockValid(){
  try{
    // The timestamp of the last activity lives in localStorage so it survives iOS killing the PWA
    // in the background; the app only locks after SECURITY_UNLOCK_MS without activity.
    const last=Number(localStorage.getItem(SECURITY_UNLOCK_KEY)||0);
    const age=Date.now()-last;
    return last>0&&age>=0&&age<SECURITY_UNLOCK_MS;
  }catch(e){return false;}
}

function markUnlocked(){
  try{localStorage.setItem(SECURITY_UNLOCK_KEY,String(Date.now()));}catch(e){}
  try{sessionStorage.removeItem(LEGACY_UNLOCK_KEY);localStorage.removeItem(LEGACY_UNLOCK_KEY);}catch(e){}
}

function clearUnlock(){
  try{localStorage.removeItem(SECURITY_UNLOCK_KEY);}catch(e){}
  try{sessionStorage.removeItem(LEGACY_UNLOCK_KEY);localStorage.removeItem(LEGACY_UNLOCK_KEY);}catch(e){}
}

// Refreshes the inactivity timer while the app is unlocked; never extends an expired unlock.
let lastActivityTouch=0;
function touchActivity(force){
  const now=Date.now();
  if(!force&&now-lastActivityTouch<5000)return;
  if(!isUnlockValid())return;
  lastActivityTouch=now;
  try{localStorage.setItem(SECURITY_UNLOCK_KEY,String(now));}catch(e){}
}
['pointerdown','keydown','touchstart','scroll'].forEach(name=>window.addEventListener(name,()=>{
  if(isUnlockValid())touchActivity(false);
  else if($('#lockScreen')?.classList.contains('hidden'))enforceAppLock();
},{passive:true,capture:true}));
window.addEventListener('pagehide',()=>touchActivity(true));

function showPinFallback(message){
  const pinArea=$('#lockPinArea');
  const bioArea=$('#lockBiometricArea');
  if(pinArea)pinArea.classList.remove('hidden');
  if(bioArea)bioArea.classList.add('hidden');
  if(message)$('#lockHint').textContent=message;
  $('#lockError').textContent='';
  setTimeout(()=>{$('#lockPinInput')?.focus();},50);
}

// Shows the lock screen and hides the app content behind it.
function showLockScreen(){
  const screen=$('#lockScreen');
  if(!screen)return;
  document.documentElement.classList.add('lock-active');
  screen.classList.remove('hidden');
  const bioArea=$('#lockBiometricArea');
  const pinArea=$('#lockPinArea');
  const canBio=!!(securityConfig.biometric&&securityConfig.credentialId&&window.PublicKeyCredential);
  $('#lockError').textContent='';
  $('#lockPinInput').value='';
  if(canBio){
    // iOS Safari requires WebAuthn to start from a direct user gesture.
    if(pinArea)pinArea.classList.add('hidden');
    if(bioArea)bioArea.classList.remove('hidden');
    $('#lockHint').textContent='Mit Face ID / Touch ID entsperren oder PIN verwenden.';
  }else{
    if(bioArea)bioArea.classList.add('hidden');
    showPinFallback('Bitte PIN eingeben');
  }
}

function hideLockScreen(){
  const screen=$('#lockScreen');
  if(screen)screen.classList.add('hidden');
  document.documentElement.classList.remove('lock-active');
}

// Locks immediately: saves pending input first, then drops the unlock state and the in-memory key.
async function lockAppNow(){
  await loadSecurityConfig();
  if(!securityConfig.enabled||!securityConfig.pinHash){
    const settingsBtn=document.querySelector('#menuPanel button[data-tab="settings"]');
    if(settingsBtn)settingsBtn.click();
    $('#securitySetupArea').classList.remove('hidden');
    $('#securityStatus').textContent='Bitte zuerst eine PIN einrichten, um die App zu schützen und die Verschlüsselung zu aktivieren.';
    return;
  }
  clearUnlock();
  showLockScreen();
}


let biometricUnlockPending=false;
function enforceAppLock(){
  if(appDatabaseInitialized&&securityConfig.enabled&&securityConfig.pinHash&&!isUnlockValid())showLockScreen();
}
// (The re-lock check on resume lives in handleAppResumed() at the end of this file.)

async function tryBiometricUnlock(){
  if(!securityConfig.biometric||!window.PublicKeyCredential||!securityConfig.credentialId){
    showPinFallback('Bitte PIN eingeben');
    return false;
  }
  try{
    biometricUnlockPending=true;
    showLockScreen();
    const credId=Uint8Array.from(atob(securityConfig.credentialId),c=>c.charCodeAt(0));
    const challenge=crypto.getRandomValues(new Uint8Array(32));
    await navigator.credentials.get({
      publicKey:{
        challenge,
        timeout:60000,
        userVerification:'required',
        allowCredentials:[{type:'public-key',id:credId,transports:['internal']}]
      }
    });
    biometricUnlockPending=false;
    markUnlocked();
    hideLockScreen();
    return true;
  }catch(e){
    biometricUnlockPending=false;
    // Keep protected content covered after a failed or cancelled biometric attempt.
    showLockScreen();
    showPinFallback('Biometrie nicht möglich – bitte PIN eingeben');
    return false;
  }
}

// Back-off after repeated wrong PINs. This only slows down guessing in the UI (it is stored in
// localStorage, so it also survives a page reload); it cannot protect against offline attacks.
const PIN_THROTTLE_KEY='gesundheitslog_pin_throttle';
function readPinThrottle(){
  try{return JSON.parse(localStorage.getItem(PIN_THROTTLE_KEY)||'null')||{fails:0,lockedUntil:0};}
  catch(error){return {fails:0,lockedUntil:0};}
}
function getPinLockRemainingMs(){return Math.max(0,(readPinThrottle().lockedUntil||0)-Date.now());}
function registerPinFailure(){
  const state=readPinThrottle();
  state.fails=(state.fails||0)+1;
  if(state.fails>=3)state.lockedUntil=Date.now()+Math.min(15*60*1000,5000*2**(state.fails-3)); // 5 s, 10 s, 20 s ... max. 15 min
  try{localStorage.setItem(PIN_THROTTLE_KEY,JSON.stringify(state));}catch(error){}
}
function clearPinThrottle(){try{localStorage.removeItem(PIN_THROTTLE_KEY);}catch(error){}}
// Verifies the PIN (respecting the back-off), then loads the data key and unlocks the app.
async function tryPinUnlock(pin){
  if(!/^\d{4}$/.test(pin)){
    $('#lockError').textContent='Bitte 4 Ziffern eingeben.';
    return false;
  }
  if(!securityConfig.pinHash||!securityConfig.pinSalt){
    $('#lockError').textContent='Kein PIN hinterlegt.';
    return false;
  }
  const waitMs=getPinLockRemainingMs();
  if(waitMs>0){
    $('#lockError').textContent='Zu viele Versuche. Bitte '+Math.ceil(waitMs/1000)+' Sekunden warten.';
    return false;
  }
  const {hash}=await hashPin(pin,securityConfig.pinSalt);
  if(hash!==securityConfig.pinHash){
    registerPinFailure();
    const lockMs=getPinLockRemainingMs();
    $('#lockError').textContent=lockMs>0?'PIN ist falsch. Bitte '+Math.ceil(lockMs/1000)+' Sekunden warten.':'PIN ist falsch.';
    return false;
  }
  clearPinThrottle();
  const storedKey=await loadDataEncryptionKey();
  const keyVersion=await readStoredValue('appState','dataEncryptionKeyVersion');
  if(storedKey&&keyVersion===2){
    HEALTH_DATA_KEY_PROMISE=Promise.resolve(storedKey);
  }else{
    await activatePinEncryption(pin,securityConfig.pinSalt);
  }
  markUnlocked();
  hideLockScreen();
  return true;
}

// Registers a platform authenticator (Face ID / Touch ID) as a convenience unlock; the PIN remains the fallback.
async function registerBiometric(){
  if(!window.PublicKeyCredential)return null;
  try{
    const challenge=crypto.getRandomValues(new Uint8Array(32));
    const userId=crypto.getRandomValues(new Uint8Array(16));
    const cred=await navigator.credentials.create({
      publicKey:{
        challenge,
        rp:{name:'Gesundheits-Log',id:location.hostname||'localhost'},
        user:{id:userId,name:'gesundheitslog-user',displayName:'Gesundheits-Log'},
        pubKeyCredParams:[{alg:-7,type:'public-key'},{alg:-257,type:'public-key'}],
        authenticatorSelection:{authenticatorAttachment:'platform',userVerification:'required',residentKey:'discouraged'},
        timeout:60000
      }
    });
    if(!cred)return null;
    return btoa(String.fromCharCode(...new Uint8Array(cred.rawId)));
  }catch(e){
    console.warn('Biometrie-Registrierung fehlgeschlagen',e);
    return null;
  }
}

function updateSecurityUI(){
  const setup=$('#securitySetupArea');
  const active=$('#securityActiveInfo');
  if(!setup||!active)return;
  if(securityConfig.pinHash){
    setup.classList.add('hidden');
    active.classList.remove('hidden');
    const bioText=securityConfig.biometric?'Biometrie aktiv':'Biometrie aus';
    $('#securityActiveHint').textContent=securityConfig.enabled
      ?`App-Schutz ist aktiv (${bioText}). PIN ist eingerichtet. Die gespeicherten Daten bleiben verschlüsselt.`
      :`App-Schutz ist deaktiviert (${bioText}). Die gespeicherten Daten bleiben weiterhin verschlüsselt.`;
    const bioBtn=$('#securityBiometricToggleBtn');
    if(bioBtn){
      bioBtn.textContent=securityConfig.biometric?'Biometrie ausschalten':'Biometrie einschalten';
    }
    $('#securityToggleBtn').textContent=securityConfig.enabled?'App-Schutz deaktivieren':'App-Schutz aktivieren';
  }else{
    setup.classList.remove('hidden');
    active.classList.add('hidden');
  }
}

// Startup gate: shows the lock screen unless the inactivity window is still valid.
async function ensureAppUnlocked(){
  await loadSecurityConfig();
  updateSecurityUI();
  if(!securityConfig.enabled||!securityConfig.pinHash){
    clearUnlock();
    hideLockScreen();
    $('#lockPinInput').value='';
    $('#lockPinArea').classList.remove('hidden');
    $('#lockBiometricArea').classList.add('hidden');
    return;
  }
  if(isUnlockValid()){
    hideLockScreen();
    return;
  }
  showLockScreen();
}

// Event listeners for the lock screen and the security settings
document.getElementById('lockPinBtn')?.addEventListener('click',async()=>{
  await tryPinUnlock($('#lockPinInput').value.trim());
});
document.getElementById('lockPinInput')?.addEventListener('keydown',async(ev)=>{
  if(ev.key==='Enter')await tryPinUnlock($('#lockPinInput').value.trim());
});
document.getElementById('lockBiometricBtn')?.addEventListener('click',()=>tryBiometricUnlock());

// TEMPORARY DEVELOPMENT BYPASS: remove this button and handler before public launch.
document.getElementById('lockForceLoginBtn')?.addEventListener('click',async()=>{
  const button=$('#lockForceLoginBtn');
  button.disabled=true;
  try{
    const storedKey=await loadDataEncryptionKey();
    const keyVersion=await readStoredValue('appState','dataEncryptionKeyVersion');
    if(!storedKey||keyVersion!==2){
      $('#lockError').textContent='Der gespeicherte Verschlüsselungsschlüssel ist nicht verfügbar. Bitte regulär anmelden.';
      return;
    }
    HEALTH_DATA_KEY_PROMISE=Promise.resolve(storedKey);
    clearPinThrottle();
    markUnlocked();
    hideLockScreen();
  }catch(error){
    console.error('Force Login fehlgeschlagen:',error);
    $('#lockError').textContent='Force Login fehlgeschlagen.';
  }finally{
    button.disabled=false;
  }
});

// The PIN fields are deliberately not treated as new-password fields (no password manager prompts):
// both inputs are the same four-digit numeric PIN and are compared before saving.
['securityPinNew','securityPinConfirm'].forEach(id=>{
  const field=document.getElementById(id);
  field?.addEventListener('input',()=>{
    field.value=field.value.replace(/[^0-9]/g,'').slice(0,4);
    const first=$('#securityPinNew').value;
    const second=$('#securityPinConfirm').value;
    const status=$('#securityStatus');
    status.classList.remove('security-error');
    if(second.length===4&&first!==second){
      status.textContent='PINs stimmen nicht überein.';
      status.classList.add('security-error');
    }else if(first.length===4&&second.length===4&&first===second){
      status.textContent='PINs stimmen überein.';
    }else status.textContent='';
  });
});
document.getElementById('securityBiometricToggleBtn')?.addEventListener('click',async()=>{
  const status=$('#securityToggleStatus');
  status.textContent='';
  const prevBiometric=securityConfig.biometric;
  const prevCredentialId=securityConfig.credentialId;
  try{
    if(securityConfig.biometric){
      securityConfig.biometric=false;
      securityConfig.credentialId=null;
      await saveSecurityConfig();
      status.textContent='Biometrie ausgeschaltet. Entsperren erfolgt jetzt per PIN.';
    }else{
      const credId=await registerBiometric();
      if(!credId){
        status.textContent='Biometrie konnte nicht aktiviert werden.';
        return;
      }
      securityConfig.biometric=true;
      securityConfig.credentialId=credId;
      await saveSecurityConfig();
      status.textContent='Biometrie eingeschaltet.';
    }
    updateSecurityUI();
  }catch(error){
    securityConfig.biometric=prevBiometric;
    securityConfig.credentialId=prevCredentialId;
    status.textContent='Biometrie-Einstellung konnte nicht gespeichert werden: '+error.message;
  }
});
document.getElementById('securityToggleBtn')?.addEventListener('click',async()=>{
  const status=$('#securityToggleStatus');
  status.textContent='';
  securityConfig.enabled=!securityConfig.enabled;
  try{
    await saveSecurityConfig();
    if(!securityConfig.enabled){
      clearUnlock();
      hideLockScreen();
      status.textContent='App-Schutz deaktiviert. Die Datenbank bleibt weiterhin verschlüsselt.';
    }else{
      markUnlocked();
      status.textContent='App-Schutz aktiviert. Beim nächsten Öffnen ist wieder eine PIN erforderlich.';
    }
    updateSecurityUI();
  }catch(error){
    securityConfig.enabled=!securityConfig.enabled;
    status.textContent='Einstellung konnte nicht gespeichert werden: '+error.message;
  }
});
document.getElementById('securitySaveBtn')?.addEventListener('click',async()=>{
  const pin=$('#securityPinNew').value;
  const confirm=$('#securityPinConfirm').value;
  const status=$('#securityStatus');
  status.classList.remove('security-error');
  if(!/^\d{4}$/.test(pin)||!/^\d{4}$/.test(confirm)){
    status.textContent='Bitte gib in beiden Feldern genau 4 Ziffern ein.';
    status.classList.add('security-error');
    return;
  }
  if(pin!==confirm){
    status.textContent='PINs stimmen nicht überein.';
    status.classList.add('security-error');
    return;
  }
  const useBiometric=!!$('#securityBiometric').checked;
  status.textContent=useBiometric?'Biometrie wird eingerichtet …':'PIN wird gespeichert …';
  // Begin WebAuthn synchronously in the click handler, before awaiting PIN hashing.
  const biometricPromise=useBiometric?registerBiometric():Promise.resolve(null);
  const {hash,salt}=await hashPin(pin);
  // Wait for the Face ID / Touch ID prompt BEFORE any stored data is touched. The key, the converted
  // records and the security config are then written together in one transaction (see activatePinEncryption).
  const credId=useBiometric?await biometricPromise:null;
  const record={enabled:true,pinHash:hash,pinSalt:salt,biometric:!!credId,credentialId:credId||null};
  try{
    await activatePinEncryption(pin,salt,record);
  }catch(error){
    status.textContent='Verschlüsselungsschlüssel konnte nicht gespeichert werden: '+error.message;
    status.classList.add('security-error');
    return;
  }
  securityConfig.enabled=true;
  securityConfig.pinHash=hash;
  securityConfig.pinSalt=salt;
  securityConfig.biometric=!!credId;
  securityConfig.credentialId=credId||null;
  if(useBiometric){
    status.textContent=credId?'Schutz mit Biometrie und PIN gespeichert.':'Biometrie konnte nicht eingerichtet werden. Schutz nur mit PIN gespeichert.';
  }else{
    status.textContent='Schutz mit PIN gespeichert.';
  }
  markUnlocked();
  updateSecurityUI();
  $('#securityPinNew').value='';
  $('#securityPinConfirm').value='';
  await finishFirstTimeSetup();
});


// ---- Change PIN ---------------------------------------------------------------------------------
// Development-only: skip verification of the old PIN while testing PIN changes.
// All data is still re-encrypted with a key derived from the new PIN inside ONE transaction.
// Remove this bypass before the public release.
(function setupChangePin(){
  const area=$('#securityChangePinArea'),openBtn=$('#securityChangePinBtn'),saveBtn=$('#securityChangePinSave');
  const cancelBtn=$('#securityChangePinCancel'),status=$('#securityChangePinStatus');
  if(!area||!openBtn||!saveBtn||!status)return;
  const oldPinInput=$('#securityPinOld');
  const newPinInput=$('#securityPinChangeNew');
  const confirmInput=$('#securityPinChangeConfirm');
  if(!oldPinInput||!newPinInput||!confirmInput)return;
  oldPinInput.disabled=true;
  oldPinInput.placeholder='Wird im Entwicklungsmodus übersprungen';
  const reset=()=>{oldPinInput.value='';newPinInput.value='';confirmInput.value='';status.textContent='';status.classList.remove('security-error');};
  const fail=message=>{status.textContent=message;status.classList.add('security-error');};
  openBtn.addEventListener('click',()=>{reset();area.classList.toggle('hidden');});
  cancelBtn?.addEventListener('click',()=>{reset();area.classList.add('hidden');});
  saveBtn.addEventListener('click',async()=>{
    status.classList.remove('security-error');
    const [newPin,confirmPin]=[newPinInput.value,confirmInput.value];
    if(![newPin,confirmPin].every(value=>/^\d{4}$/.test(value)))return fail('Bitte in beiden neuen PIN-Feldern genau 4 Ziffern eingeben.');
    if(newPin!==confirmPin)return fail('Die neuen PINs stimmen nicht überein.');
    if(!securityConfig.pinHash||!securityConfig.pinSalt)return fail('Es ist noch keine PIN eingerichtet.');
    const waitMs=getPinLockRemainingMs();
    if(waitMs>0)return fail('Zu viele Versuche. Bitte '+Math.ceil(waitMs/1000)+' Sekunden warten.');
    saveBtn.disabled=true;
    status.textContent='PIN wird geändert …';
    try{
      clearPinThrottle();
      const {hash,salt}=await hashPin(newPin);
      const record={enabled:securityConfig.enabled,pinHash:hash,pinSalt:salt,biometric:securityConfig.biometric,credentialId:securityConfig.credentialId};
      await activatePinEncryption(newPin,salt,record);
      Object.assign(securityConfig,record);
      markUnlocked();
      updateSecurityUI();
      reset();
      area.classList.add('hidden');
      $('#securityToggleStatus').textContent='PIN geändert. Sicherungsdateien, die du mit der alten PIN exportiert hast, brauchen weiterhin die alte PIN.';
    }catch(error){
      fail('PIN konnte nicht geändert werden: '+error.message);
    }finally{
      saveBtn.disabled=false;
    }
  });
})();

// First-time visitors must configure encryption; returning users go straight to the app lock.
async function init(){buildRatings();db=await openDB();const storedDataKey=await loadDataEncryptionKey();const storedDataKeyVersion=await readStoredValue('appState','dataEncryptionKeyVersion');if(storedDataKey&&storedDataKeyVersion===2){HEALTH_DATA_KEY_PROMISE=Promise.resolve(storedDataKey);HEALTH_DATA_KEY_VERSION=2;}await migrateLegacyLocalStorage();await deleteStoredValue('appState','authorName');await restoreInternalBackupIfNeeded();await migrateHealthDataEncryption();await loadProfile();feelingCategories=normalizeFeelingCategories(await readStoredValue('profile','feelingCategories'));if(await readStoredValue('profile','feelingCategories')===null)await writeStoredValue('profile','feelingCategories',feelingCategories);renderFeelingCategories();const es=await getAll('entries');entries=Object.fromEntries(es.map(e=>[e.date,e]));const ms=await getAll('meds');meds={list:ms.map(normalizeMedication)};conditions=await getAll('conditions');events=await getAll('events');/* Removed: a startup cleanup that silently DELETED every condition entry whose name matched an old starter name and had no date or note. */setEntryDateToToday();$('#eventDate').value=localTodayISO();fill($('#date').value);render();renderMeds();renderConditions();renderEvents();await ensureAppUnlocked();}
// ONE central handler for "app left" / "app came back". It replaces five separate listeners
// that each did a part of this job (update check, re-lock, date refresh, flush on hide).
function handleAppResumed(){
  updateDiaryDateLimit();   // the calendar day may have changed while the app was in the background
  enforceAppLock();         // re-lock when the unlock window has expired
  if(appWasHidden){appWasHidden=false;checkForPublishedUpdate();}
}
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden'){
    appWasHidden=true;
    touchActivity(true);
    // Persist unsaved input and refresh the internal snapshot before the app may be suspended.
    flushAutoSave().then(()=>flushInternalBackup()).catch(error=>console.warn('Sicherung beim Verlassen fehlgeschlagen:',error));
    return;
  }
  handleAppResumed();
});
window.addEventListener('pageshow',event=>{
  if(event.persisted)appWasHidden=true;   // restored from the back/forward cache: treat like a resume
  if(document.visibilityState==='visible')handleAppResumed();
});
window.addEventListener('focus',()=>{      // desktop: window focus without a visibility change
  if(document.visibilityState==='visible'){updateDiaryDateLimit();enforceAppLock();}
});
// Initialize the database before showing the mandatory encryption setup
// or activating a newly installed service worker.
const startupStatus=$('#welcomeUpdateStatus');
let welcomeTestMode=false;
function updateWelcomeTestScreen(){
  const statusArea=$('#welcomeTestStatusArea');
  const setup=$('#securitySetupArea');
  if(!statusArea||!setup)return;
  const configured=!!securityConfig.pinHash;
  statusArea.classList.toggle('hidden',!welcomeTestMode||!configured);
  setup.classList.toggle('hidden',welcomeTestMode&&configured);
  if(welcomeTestMode&&configured){
    const protection=securityConfig.enabled?'App-Schutz ist aktiv.':'App-Schutz ist derzeit deaktiviert.';
    const biometric=securityConfig.biometric?'Biometrie ist eingerichtet.':'Entsperren erfolgt mit der PIN.';
    $('#welcomeTestStatus').textContent=protection+' '+biometric+' Deine bestehende PIN und Verschlüsselung bleiben unverändert.';
  }
}
function showWelcomePage(page){
  const intro=$('#welcomeIntroPage');
  const protection=$('#welcomeProtectionPage');
  if(!intro||!protection)return;
  const showProtection=page==='protection';
  intro.classList.toggle('active',!showProtection);
  protection.classList.toggle('active',showProtection);
  if(showProtection)updateWelcomeTestScreen();
}
$('#welcomeNext')?.addEventListener('click',()=>showWelcomePage('protection'));
// The start-screen test button is a developer tool: it only appears when the page is opened with ?dev
if(new URLSearchParams(location.search).has('dev'))$('#welcomeTestWrap')?.classList.remove('hidden');
$('#welcomeTestButton')?.addEventListener('click',()=>{
  welcomeTestMode=true;
  document.documentElement.classList.remove('welcome-seen');
  showWelcomePage('intro');
  $('#welcomePages').scrollLeft=0;
  $('#welcomeScreen').classList.remove('hidden');
  window.scrollTo({top:0,behavior:'instant'});
});
$('#welcomeTestSettingsButton')?.addEventListener('click',()=>{
  welcomeTestMode=false;
  $('#welcomeScreen').classList.add('hidden');
  document.documentElement.classList.add('welcome-seen');
  const settingsButton=document.querySelector('#menuPanel button[data-tab="settings"]');
  if(settingsButton)settingsButton.click();
});

async function finishFirstTimeSetup(){
  welcomeTestMode=false;
  $('#welcomeScreen').classList.add('hidden');
  document.documentElement.classList.add('welcome-seen');
  try{sessionStorage.setItem('gesundheitslog_welcome_seen_tab','1');}catch(error){}
  showTab('diary');
  closeMainMenu();
  await storeCurrentView('diary',0);
  window.scrollTo({top:0,behavior:'instant'});
}
// ---- Export reminder + persistent storage ------------------------------------------------------
// The app keeps all data in this browser only, so a regular exported file is the real safety net.
// "lastExportAt" is stored in appState (not secret) and drives a hint in the data tab and a banner in the diary.
const EXPORT_REMINDER_DAYS=14;
const FIRST_EXPORT_REMINDER_DELAY_DAYS=7;
const REMINDER_DISMISSED_KEY='gesundheitslog_reminder_dismissed';
let lastExportAt=null;
let firstDataAt=null;
async function recordLastExport(){
  lastExportAt=Date.now();
  try{await writeStoredValue('appState','lastExportAt',lastExportAt);}
  catch(error){console.warn('Zeitpunkt des letzten Exports konnte nicht gespeichert werden:',error);}
  renderBackupReminder();
}
function describeDaysAgo(timestamp){
  const days=Math.floor((Date.now()-timestamp)/86400000);
  return days<=0?'heute':days===1?'gestern':'vor '+days+' Tagen';
}
function renderBackupReminder(){
  const hint=$('#backupAgeHint'),banner=$('#exportReminder'),text=$('#exportReminderText');
  const hasData=Object.keys(entries).length>0||meds.list.length>0||conditions.length>0||events.length>0;
  if(hasData&&firstDataAt===null){
    firstDataAt=Date.now();
    writeStoredValue('appState','firstDataAt',firstDataAt).catch(error=>console.warn('Beginn der Datenerfassung konnte nicht gespeichert werden:',error));
  }else if(!hasData&&firstDataAt!==null){
    firstDataAt=null;
    deleteStoredValue('appState','firstDataAt').catch(error=>console.warn('Beginn der Datenerfassung konnte nicht zurückgesetzt werden:',error));
  }
  const neverExported=lastExportAt===null;
  const firstDataAge=firstDataAt===null?0:Date.now()-firstDataAt;
  const overdue=hasData&&(neverExported
    ?firstDataAt!==null&&firstDataAge>=FIRST_EXPORT_REMINDER_DELAY_DAYS*86400000
    :(Date.now()-lastExportAt)>=EXPORT_REMINDER_DAYS*86400000);
  if(hint){
    hint.textContent=neverExported?'Noch keine Sicherung exportiert.':'Letzte exportierte Sicherung: '+de(iso(new Date(lastExportAt)))+' ('+describeDaysAgo(lastExportAt)+').';
    hint.classList.toggle('backup-overdue',overdue);
  }
  let dismissed=false;
  try{dismissed=sessionStorage.getItem(REMINDER_DISMISSED_KEY)==='1';}catch(error){}
  if(text)text.textContent=neverExported
    ?'Du hast noch keine Sicherung exportiert. Exportiere jetzt eine Datei und bewahre sie außerhalb dieses Geräts auf.'
    :'Deine letzte exportierte Sicherung ist '+Math.floor((Date.now()-lastExportAt)/86400000)+' Tage alt. Exportiere eine neue Datei und bewahre sie außerhalb dieses Geräts auf.';
  if(banner)banner.classList.toggle('hidden',!overdue||dismissed);
}
$('#exportReminderGo')?.addEventListener('click',()=>{
  const dataTab=document.querySelector('#menuPanel button[data-tab="data"]');
  if(dataTab)dataTab.click();
});
$('#exportReminderLater')?.addEventListener('click',()=>{
  try{sessionStorage.setItem(REMINDER_DISMISSED_KEY,'1');}catch(error){}
  renderBackupReminder();
});
// Ask the browser to treat this site's storage as persistent (not evicted under storage pressure).
// Best effort only: the browser may refuse; no status message is shown in the interface.
async function requestPersistentStorage(){
  try{
    if(!navigator.storage||!navigator.storage.persist)return;
    await navigator.storage.persisted()||(await navigator.storage.persist());
  }catch(error){console.warn('Persistenter Speicher konnte nicht angefragt werden:',error);}
}

init().then(async()=>{
  await restoreViewAfterReload();
  updateDiaryDateNavigation();
  appDatabaseInitialized=true;
  try{
    const stored=await readStoredValue('appState','lastExportAt');
    lastExportAt=typeof stored==='number'?stored:null;
    const firstDataStored=await readStoredValue('appState','firstDataAt');
    firstDataAt=typeof firstDataStored==='number'?firstDataStored:null;
  }catch(error){}
  renderBackupReminder();
  requestPersistentStorage(); // best effort, intentionally not awaited
  window.__gesundheitsLogReady=true;
  startupStatus.textContent='Gesundheits-Log ist bereit.';
  const hasConfiguredSecurity=!!securityConfig.pinHash;
  welcomeTestMode=false;
  updateWelcomeTestScreen();
  if(hasConfiguredSecurity){
    document.documentElement.classList.add('welcome-seen');
    $('#welcomeScreen').classList.add('hidden');
    try{sessionStorage.setItem('gesundheitslog_welcome_seen_tab','1');}catch(error){}
    // Lets welcome-init.js release the scroll lock immediately on the next start (see there).
    try{localStorage.setItem('gesundheitslog_setup_done','1');}catch(error){}
  }else{
    document.documentElement.classList.remove('welcome-seen');
    try{localStorage.removeItem('gesundheitslog_setup_done');}catch(error){}
    $('#welcomeScreen').classList.remove('hidden');
    $('#welcomePages').scrollLeft=0;
    updateSecurityUI();
  }
  if(serviceWorkerRegistration && serviceWorkerRegistration.waiting){
    serviceWorkerRegistration.waiting.postMessage({type:'SKIP_WAITING'});
  }
  await checkForPublishedUpdate({force:true});
  return true;
}).catch(async error=>{
  console.error('Initialisierung fehlgeschlagen',error);
  $('#status').textContent='Initialisierung fehlgeschlagen: '+error.message;
  startupStatus.textContent='Die Datenbank konnte nicht vollständig geladen werden: '+error.message;
  // If the database opened before initialization failed, still offer the
  // configured PIN or biometric unlock instead of leaving a buttonless screen.
  try{
    if(db){
      await loadSecurityConfig();
      if(securityConfig.enabled&&securityConfig.pinHash){
        document.getElementById('welcomeScreen').classList.add('hidden');
        document.documentElement.classList.add('welcome-seen');
        showLockScreen();
      }else{
        document.documentElement.classList.remove('welcome-seen');
        $('#welcomeScreen').classList.remove('hidden');
        updateSecurityUI();
      }
    }
  }catch(recoveryError){
    console.error('Sicherheitsbildschirm konnte nicht vorbereitet werden',recoveryError);
  }
  return false;
});
