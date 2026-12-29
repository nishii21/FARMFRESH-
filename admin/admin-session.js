(function(){
"use strict";
const KEY="farmfreshAdminKey",DB="FarmFreshAdminSession",STORE="session";
function openDB(){return new Promise((resolve,reject)=>{if(!("indexedDB" in window)){reject(Error("IndexedDB unavailable"));return;}const q=indexedDB.open(DB,1);q.onupgradeneeded=()=>{if(!q.result.objectStoreNames.contains(STORE))q.result.createObjectStore(STORE);};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error||Error("Session database unavailable"));});}
async function idbWrite(value,remove){const db=await openDB();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);if(remove)store.delete(KEY);else store.put(value,KEY);tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error||Error("Session storage failed"));};});}
async function idbRead(){const db=await openDB();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readonly"),q=tx.objectStore(STORE).get(KEY);q.onsuccess=()=>{db.close();resolve(typeof q.result==="string"?q.result:"");};q.onerror=()=>{db.close();reject(q.error||Error("Session read failed"));};});}
async function save(key){
 if(!key)throw Error("Empty Admin key");
 let durable=false;
 try{localStorage.setItem(KEY,key);if(localStorage.getItem(KEY)===key)durable=true;}catch(e){}
 try{sessionStorage.setItem(KEY,key);}catch(e){}
 try{await idbWrite(key,false);if(await idbRead()===key)durable=true;}catch(e){}
 if(!durable)throw Error("Admin login could not be saved across pages. Enable site storage and try again.");
 return true;
}
async function read(){
 let key="";
 try{key=localStorage.getItem(KEY)||"";}catch(e){}
 if(!key){try{key=await idbRead();}catch(e){}}
 if(!key){try{key=sessionStorage.getItem(KEY)||"";}catch(e){}}
 if(key){
  try{localStorage.setItem(KEY,key);}catch(e){}
  try{sessionStorage.setItem(KEY,key);}catch(e){}
  try{await idbWrite(key,false);}catch(e){}
 }
 return key;
}
async function clear(){
 try{localStorage.removeItem(KEY);}catch(e){}
 try{sessionStorage.removeItem(KEY);}catch(e){}
 try{await idbWrite("",true);}catch(e){}
 return true;
}
window.FarmFreshAdminSession={save,read,clear};
})();