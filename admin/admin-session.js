(function(){
"use strict";
const KEY="farmfreshAdminKey",DB="FarmFreshAdminSession",STORE="session";
function withTimeout(promise,ms,label){return Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(Error(label||"Session storage timed out")),ms))]);}
function openDB(){return new Promise((resolve,reject)=>{if(!("indexedDB" in window)){reject(Error("IndexedDB unavailable"));return;}const q=indexedDB.open(DB,1);q.onupgradeneeded=()=>{if(!q.result.objectStoreNames.contains(STORE))q.result.createObjectStore(STORE);};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error||Error("Session database unavailable"));q.onblocked=()=>reject(Error("Session database is blocked"));});}
async function idbWrite(value,remove){const db=await openDB();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);if(remove)store.delete(KEY);else store.put(value,KEY);tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error||Error("Session storage failed"));};});}
async function idbRead(){const db=await openDB();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readonly"),q=tx.objectStore(STORE).get(KEY);q.onsuccess=()=>{db.close();resolve(typeof q.result==="string"?q.result:"");};q.onerror=()=>{db.close();reject(q.error||Error("Session read failed"));};});}
function cookieRead(){
 try{
  const prefix=KEY+"=";
  const item=document.cookie.split(";").map(x=>x.trim()).find(x=>x.startsWith(prefix));
  return item?decodeURIComponent(item.slice(prefix.length)):"";
 }catch(e){return "";}
}
function cookieWrite(key){
 try{document.cookie=KEY+"="+encodeURIComponent(key)+"; Path=/; Max-Age=2592000; SameSite=Lax; Secure";return cookieRead()===key;}catch(e){return false;}
}
async function requestPersistentStorage(){
 try{
  if(navigator.storage&&typeof navigator.storage.persist==="function"){
   const already=typeof navigator.storage.persisted==="function"?await navigator.storage.persisted():false;
   if(!already)await navigator.storage.persist();
  }
 }catch(e){console.warn("Admin persistent storage request:",e);}
}
async function save(key){
 if(!key)throw Error("Empty Admin key");
 // Write the primary same-origin persistent store immediately after successful
 // authentication. Do not let the optional browser persistence prompt delay it.
 let durable=false;
 try{localStorage.setItem(KEY,key);if(localStorage.getItem(KEY)===key)durable=true;}catch(e){}
 try{sessionStorage.setItem(KEY,key);}catch(e){}
 if(cookieWrite(key))durable=true;
 // Browser persistence and IndexedDB are secondary backups, not prerequisites
 // for the primary localStorage session.
 requestPersistentStorage().catch(e=>console.warn("Admin persistent storage request:",e));
 try{await withTimeout(idbWrite(key,false),2000,"Admin IndexedDB save timed out");if(await withTimeout(idbRead(),1500,"Admin IndexedDB verify timed out")===key)durable=true;}catch(e){console.warn("Admin IndexedDB session save:",e);}
 if(!durable)throw Error("Admin login could not be saved across pages. Enable site storage and try again.");
 return true;
}
async function read(){
 // Read synchronous browser stores first. A stalled IndexedDB request must
 // never leave the Admin screen on "Checking Admin session…" indefinitely.
 let key="";
 try{key=localStorage.getItem(KEY)||"";}catch(e){}
 if(!key){try{key=sessionStorage.getItem(KEY)||"";}catch(e){}}
 if(!key)key=cookieRead();
 if(!key){try{key=await withTimeout(idbRead(),1500,"Admin session database timed out");}catch(e){console.warn("Admin IndexedDB session read:",e);}}
 if(key){
  try{localStorage.setItem(KEY,key);}catch(e){}
  try{sessionStorage.setItem(KEY,key);}catch(e){}
  cookieWrite(key);
  // Repair IndexedDB in the background; don't block dashboard restoration.
  idbWrite(key,false).catch(e=>console.warn("Admin session IndexedDB repair:",e));
 }
 return key;
}
async function diagnose(){
 const result={localStorage:false,sessionStorage:false,cookie:false,indexedDB:false,persistentStorage:"unknown",standalone:false};
 try{result.localStorage=!!localStorage.getItem(KEY);}catch(e){result.localStorage=false;}
 try{result.sessionStorage=!!sessionStorage.getItem(KEY);}catch(e){result.sessionStorage=false;}
 try{result.cookie=!!cookieRead();}catch(e){result.cookie=false;}
 try{result.indexedDB=!!(await withTimeout(idbRead(),1200,"Admin session database timed out"));}catch(e){result.indexedDB=false;}
 try{if(navigator.storage&&typeof navigator.storage.persisted==="function")result.persistentStorage=(await navigator.storage.persisted())?"granted":"not granted";}catch(e){result.persistentStorage="unavailable";}
 try{result.standalone=!!(matchMedia("(display-mode: standalone)").matches||navigator.standalone===true);}catch(e){}
 return result;
}
async function clear(){
 try{localStorage.removeItem(KEY);}catch(e){}
 try{sessionStorage.removeItem(KEY);}catch(e){}
 try{document.cookie=KEY+"=; Path=/; Max-Age=0; SameSite=Lax; Secure";}catch(e){}
 try{await idbWrite("",true);}catch(e){}
 return true;
}
window.FarmFreshAdminSession={save,read,clear,diagnose};
})();