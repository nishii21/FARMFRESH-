(function(){
"use strict";
function bind(){
 const button=document.getElementById("loginBtn");
 const input=document.getElementById("adminKey");
 const message=document.getElementById("message");
 if(!button||button.dataset.loginBound==="1")return;
 button.dataset.loginBound="1";
 button.addEventListener("click",function(event){
  event.preventDefault();
  if(typeof window.login!=="function"){
   if(message)message.textContent="Login script did not load. Please refresh the page once.";
   return;
  }
  window.login();
 });
 if(input)input.addEventListener("keydown",function(event){
  if(event.key==="Enter"){event.preventDefault();button.click();}
 });
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bind,{once:true});else bind();
})();