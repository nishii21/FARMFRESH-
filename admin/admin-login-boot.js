(function(){
"use strict";
const API="https://farmfresh-api.nishanthgangadhari666.workers.dev";
function el(id){return document.getElementById(id);}
async function handleLogin(event){
 window.adminLoginGeneration=(window.adminLoginGeneration||0)+1;
 if(event){event.preventDefault();event.stopImmediatePropagation();}
 const key=(el("adminKey")&&el("adminKey").value||"").trim();
 const button=el("loginBtn"),message=el("message");
 if(!key){if(message)message.textContent="Enter the Admin API key.";return;}
 if(button){button.disabled=true;button.textContent="Connecting…";}
 if(message)message.textContent="Connecting securely to FarmFresh…";
 try{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
  let response;
  try{response=await fetch(API+"/admin/delivery-drivers",{method:"GET",cache:"no-store",signal:controller.signal,headers:{Authorization:"Bearer "+key}});}
  finally{clearTimeout(timer);}
  const data=await response.json().catch(()=>({}));
  if(!response.ok||data.success!==true)throw new Error(data.error||("Login failed (HTTP "+response.status+")."));
  if(!window.FarmFreshAdminSession)throw new Error("Admin session module did not load. Reload the page and retry.");
  await window.FarmFreshAdminSession.save(key);
  if(typeof window.setAdminSessionKey==="function")window.setAdminSessionKey(key);
  if(el("loginPanel"))el("loginPanel").classList.add("hidden");
  if(el("dashboard"))el("dashboard").classList.remove("hidden");
  if(message)message.textContent="Login successful. Loading Admin Dashboard…";
  if(typeof window.refresh==="function"){
   await window.refresh();
   if(typeof window.updateSupportRedDot==="function")window.updateSupportRedDot();
   if(message)message.textContent="Admin Dashboard loaded successfully.";
  }else if(message){
   message.textContent="Login verified and session saved, but dashboard scripts failed to initialize. Please reload once.";
  }
 }catch(error){
  if(message)message.textContent=error.name==="AbortError"?"Admin server timed out. Please try again.":error.message||"Login failed. Please try again.";
 }finally{
  if(button){button.disabled=false;button.textContent="Login";}
 }
}
function bind(){
 const button=el("loginBtn");
 if(!button)return;
 button.removeAttribute("onclick");
 button.addEventListener("click",handleLogin,true);
 window.login=handleLogin;
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bind,{once:true});else bind();
})();