(function(){
"use strict";
const KEY="farmfreshAdminKey",COOKIE_KEY="farmfreshAdminSessionV2",DB="FarmFreshAdminSession",STORE="session";
const VALIDATE_URL="https://farmfresh-api.nishanthgangadhari666.workers.dev/admin/delivery-drivers";
function readCookie(){try{const items=document.cookie.split(";").map(x=>x.trim());const own=items.find(x=>x.startsWith(COOKIE_KEY+"="));if(own)return decodeURIComponent(own.slice(COOKIE_KEY.length+1));const shared=items.find(x=>x.startsWith(KEY+"="));return shared?decodeURIComponent(shared.slice(KEY.length+1)):"";}catch(e){return "";}}
function writeCookie(value){try{document.cookie=COOKIE_KEY+"="+encodeURIComponent(value)+"; Path=/; Max-Age=2592000; Secure; SameSite=Lax";return readCookie()===value;}catch(e){return false;}}
function openDB(){return new Promise((resolve,reject)=>{if(!("indexedDB" in window)){reject(Error("IndexedDB unavailable"));return;}const q=indexedDB.open(DB,1);q.onupgradeneeded=()=>{if(!q.result.objectStoreNames.contains(STORE))q.result.createObjectStore(STORE);};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error||Error("Session database unavailable"));});}
async function idbWrite(value,remove){const db=await openDB();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE);if(remove)store.delete(KEY);else store.put(value,KEY);tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error||Error("Session storage failed"));};tx.onabort=()=>{db.close();reject(tx.error||Error("Session storage aborted"));};});}
async function idbRead(){const db=await openDB();return new Promise((resolve,reject)=>{const tx=db.transaction(STORE,"readonly"),q=tx.objectStore(STORE).get(KEY);q.onsuccess=()=>{const value=typeof q.result==="string"?q.result:"";db.close();resolve(value);};q.onerror=()=>{db.close();reject(q.error||Error("Session read failed"));};});}
function localRead(){try{return localStorage.getItem(KEY)||"";}catch(e){return "";}}
function sessionRead(){try{return sessionStorage.getItem(KEY)||"";}catch(e){return "";}}
async function candidates(){const list=[];const add=value=>{if(value&&!list.includes(value))list.push(value);};add(localRead());add(sessionRead());add(readCookie());try{add(await Promise.race([idbRead(),new Promise(resolve=>setTimeout(()=>resolve(""),1500))]));}catch(e){}return list;}
async function save(key){if(!key)throw Error("Empty Admin key");let durable=false;const failures=[];
try{localStorage.setItem(KEY,key);if(localStorage.getItem(KEY)===key)durable=true;else failures.push("localStorage verification failed");}catch(e){failures.push("localStorage unavailable");}
try{sessionStorage.setItem(KEY,key);}catch(e){}
const cookie=writeCookie(key);if(cookie)durable=true;
try{await idbWrite(key,false);if(await idbRead()===key)durable=true;else failures.push("IndexedDB verification failed");}catch(e){failures.push("IndexedDB unavailable");}
if(!durable)throw Error("Admin login was not saved persistently. Enable cookies and site storage, then try again.");
return true;}
async function read(){const local=localRead();if(local)return local;const session=sessionRead();if(session)return session;const cookie=readCookie();if(cookie)return cookie;try{return await Promise.race([idbRead(),new Promise(resolve=>setTimeout(()=>resolve(""),1500))]);}catch(e){return "";}}
async function findValid(url){const list=await candidates();if(!list.length)return "";const checks=await Promise.all(list.map(async key=>{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);try{const response=await fetch(url||VALIDATE_URL,{method:"GET",cache:"no-store",signal:controller.signal,headers:{Authorization:"Bearer "+key}});const data=await response.json().catch(()=>({}));return {key,status:response.status,valid:response.ok&&data.success===true,transient:response.status!==401&&response.status!==403&&!response.ok};}catch(e){return {key,networkError:true,transient:true};}finally{clearTimeout(timer);}}));const valid=checks.find(x=>x.valid);if(valid){await save(valid.key);return valid.key;}if(checks.some(x=>x.transient))return list[0];return "";}
async function clear(){try{localStorage.removeItem(KEY);}catch(e){}try{sessionStorage.removeItem(KEY);}catch(e){}try{await idbWrite("",true);}catch(e){}try{document.cookie=COOKIE_KEY+"=; Path=/; Max-Age=0; Secure; SameSite=Lax";document.cookie=KEY+"=; Domain=farmfresh-admin.pages.dev; Path=/; Max-Age=0; Secure; SameSite=Lax";}catch(e){}}
window.FarmFreshAdminSession={save,read,findValid,clear};
})();