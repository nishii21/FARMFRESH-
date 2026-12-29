(function(){
"use strict";
const API="https://farmfresh-api.nishanthgangadhari666.workers.dev";
function message(text){const el=document.getElementById("message");if(el)el.textContent=text;}
async function directLogin(){
 const key=(document.getElementById("adminKey")?.value||"").trim();
 const button=document.getElementById("loginBtn");
 if(!key){message("Enter the Admin API key.");return;}
 if(button){button.disabled=true;button.textContent="Logging in…";}
 message("Connecting securely to FarmFresh…");
 try{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
  let response;
  try{response=await fetch(API+"/admin/delivery-drivers",{method:"GET",cache:"no-store",signal:controller.signal,headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"}});}
  finally{clearTimeout(timer);}
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.success)throw Error(data.error||("Login failed (HTTP "+response.status+")."));
  if(!window.FarmFreshAdminSession)throw Error("Admin session module did not load. Reload the page.");
  await window.FarmFreshAdminSession.save(key);
  if(typeof window.setAdminSessionKey==="function")window.setAdminSessionKey(key);
  const loginPanel=document.getElementById("loginPanel"),dashboard=document.getElementById("dashboard");
  if(loginPanel)loginPanel.classList.add("hidden");
  if(dashboard)dashboard.classList.remove("hidden");
  message("Login successful. Loading Admin Dashboard…");
  if(typeof window.completeAdminLogin==="function")await window.completeAdminLogin(key);
  else if(typeof window.refresh==="function")await window.refresh();
  message("Admin Dashboard loaded successfully.");
 }catch(error){message(error.name==="AbortError"?"Admin server is taking too long to respond. Please try again.":error.message||"Admin login failed.");}
 finally{if(button){button.disabled=false;button.textContent="Login";}}
}
window.FarmFreshDirectAdminLogin=directLogin;
function bind(){
 const button=document.getElementById("loginBtn");
 if(!button||button.dataset.directLoginBound)return;
 button.dataset.directLoginBound="1";
 button.addEventListener("click",function(event){
  if(typeof window.login!=="function"){
   event.preventDefault();event.stopImmediatePropagation();directLogin();
  }
 },true);
 const input=document.getElementById("adminKey");
 if(input)input.addEventListener("keydown",event=>{if(event.key==="Enter"&&typeof window.login!=="function"){event.preventDefault();directLogin();}});
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bind,{once:true});else bind();
})();