(function(){
"use strict";
const KEY="farmfreshAdminKey";
function redirectToLogin(){
 const target=new URL("index.html?loggedOut=1",location.href);
 location.replace(target.href);
}
function addLogout(){
 if(document.getElementById("dashboard")||document.getElementById("adminGlobalLogout"))return;
 const header=document.querySelector("header");
 if(!header)return;
 const button=document.createElement("button");
 button.id="adminGlobalLogout";button.type="button";button.textContent="Logout";
 button.style.cssText="position:fixed;top:12px;right:12px;z-index:10000;width:auto;margin:0;padding:8px 13px;border:1px solid #dce8dd;border-radius:9px;background:#fff;color:#176b3a;font-weight:700;box-shadow:0 2px 8px #0002";
 button.addEventListener("click",async()=>{
  button.disabled=true;button.textContent="Logging out…";
  try{if(window.FarmFreshAdminSession)await window.FarmFreshAdminSession.clear();}
  finally{redirectToLogin();}
 });
 document.body.appendChild(button);
}
// All Admin pages share the same origin and saved session. Removing the shared
// localStorage key means an explicit Logout in any tab ends every Admin tab.
window.addEventListener("storage",event=>{
 if(event.key===KEY&&event.newValue===null)redirectToLogin();
});
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",addLogout,{once:true});else addLogout();
})();