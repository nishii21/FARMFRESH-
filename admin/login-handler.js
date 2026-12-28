(function(){
"use strict";
const API="https://farmfresh-api.nishanthgangadhari666.workers.dev";
function byId(id){return document.getElementById(id);}
async function handleAdminLogin(){
 window.adminLoginGeneration=(window.adminLoginGeneration||0)+1;
 const key=(byId("adminKey")?.value||"").trim();
 const message=byId("message");
 const button=byId("loginBtn");
 if(!key){if(message)message.textContent="Enter the Admin API key.";return;}
 if(button){button.disabled=true;button.textContent="Logging in…";}
 if(message)message.textContent="Connecting securely to FarmFresh…";
 try{
  const response=await fetch(API+"/admin/delivery-drivers",{method:"GET",cache:"no-store",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json"}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok||!data.success)throw new Error(data.error||("Login failed (HTTP "+response.status+")."));
  // Complete the authenticated transition here; do not depend on a second
  // inline-script bridge being registered successfully.
  localStorage.setItem("farmfreshAdminKey",key);
  try{sessionStorage.setItem("farmfreshAdminKey",key)}catch(e){}
  if(typeof window.setAdminSessionKey==="function")window.setAdminSessionKey(key);
  const loginPanel=byId("loginPanel");
  const dashboard=byId("dashboard");
  if(!loginPanel||!dashboard)throw new Error("Admin page layout is incomplete. Please reload the latest Admin app.");
  loginPanel.classList.add("hidden");
  dashboard.classList.remove("hidden");
  if(message)message.textContent="Login successful. Loading Admin Dashboard…";
  if(button){button.disabled=false;button.textContent="Login";}
  if(typeof window.refresh==="function"){
   await window.refresh();
   if(typeof window.updateSupportRedDot==="function")window.updateSupportRedDot();
   if(message)message.textContent="Admin Dashboard loaded successfully.";
  }else{
   if(message)message.textContent="Dashboard opened. Please use Refresh to load orders.";
  }
 }catch(error){
  if(message)message.textContent=error.message==="Failed to fetch"?"Could not connect to FarmFresh server. Check your internet connection and try again.":error.message;
  if(button){button.disabled=false;button.textContent="Login";}
 }
}
window.login=handleAdminLogin;
document.addEventListener("DOMContentLoaded",function(){
 const button=byId("loginBtn");
 if(button){
  button.removeAttribute("onclick");
  button.addEventListener("click",handleAdminLogin);
 }
});
})();