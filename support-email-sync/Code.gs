/**
 * FarmFresh Gmail -> Admin Support Inbox sync.
 * Uses Gmail API with gmail.readonly only; never sends or deletes mail.
 * Script properties required:
 * FARMFRESH_WORKER_URL
 * FARMFRESH_EMAIL_SYNC_SECRET
 */
const SUPPORT_EMAIL = "farmfreshcontactsupport@gmail.com";

function syncFarmFreshSupportEmails() {
  const props = PropertiesService.getScriptProperties();
  const workerUrl = (props.getProperty("FARMFRESH_WORKER_URL") || "").replace(/\/$/, "");
  const secret = props.getProperty("FARMFRESH_EMAIL_SYNC_SECRET") || "";
  if (!workerUrl || !secret) throw new Error("Missing FarmFresh Script Properties.");

  const token = ScriptApp.getOAuthToken();
  const query = encodeURIComponent("to:" + SUPPORT_EMAIL + " -from:" + SUPPORT_EMAIL);
  const listResponse = UrlFetchApp.fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages?q=" + query + "&maxResults=50",
    { headers: { Authorization: "Bearer " + token }, muteHttpExceptions: true }
  );
  if (listResponse.getResponseCode() !== 200) {
    throw new Error("Gmail list failed: " + listResponse.getResponseCode() + " " + listResponse.getContentText());
  }
  const listed = JSON.parse(listResponse.getContentText());
  (listed.messages || []).forEach(item => {
    const msgResponse = UrlFetchApp.fetch(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/" + encodeURIComponent(item.id) + "?format=full",
      { headers: { Authorization: "Bearer " + token }, muteHttpExceptions: true }
    );
    if (msgResponse.getResponseCode() !== 200) {
      console.error("Gmail message read failed: " + item.id + " " + msgResponse.getResponseCode());
      return;
    }
    const mail = JSON.parse(msgResponse.getContentText());
    const headers = (mail.payload && mail.payload.headers) || [];
    const header = name => {
      const found = headers.find(h => (h.name || "").toLowerCase() === name.toLowerCase());
      return found ? found.value : "";
    };
    const from = header("From");
    const to = header("To");
    if (!to.toLowerCase().includes(SUPPORT_EMAIL) || from.toLowerCase().includes(SUPPORT_EMAIL)) return;

    const body = extractFarmFreshPlainText_(mail.payload || {});
    const response = UrlFetchApp.fetch(workerUrl + "/support/email-ingest", {
      method: "post",
      contentType: "application/json",
      headers: { "X-FarmFresh-Mail-Secret": secret },
      payload: JSON.stringify({
        gmailMessageId: mail.id,
        emailFrom: from,
        subject: header("Subject") || "Email Support",
        message: body.slice(0, 10000) || "(No plain-text message body)",
        receivedAt: new Date(Number(mail.internalDate || Date.now())).toISOString()
      }),
      muteHttpExceptions: true
    });
    if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
      console.error("FarmFresh ingest failed: " + mail.id + " " + response.getResponseCode() + " " + response.getContentText());
    }
  });
}

function extractFarmFreshPlainText_(part) {
  if (part.mimeType === "text/plain" && part.body && part.body.data) {
    return Utilities.newBlob(Utilities.base64DecodeWebSafe(part.body.data)).getDataAsString("UTF-8");
  }
  const parts = part.parts || [];
  for (let i = 0; i < parts.length; i++) {
    const found = extractFarmFreshPlainText_(parts[i]);
    if (found) return found;
  }
  if (part.mimeType === "text/html" && part.body && part.body.data) {
    return Utilities.newBlob(Utilities.base64DecodeWebSafe(part.body.data)).getDataAsString("UTF-8").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  }
  return "";
}

function installFarmFreshEmailSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === "syncFarmFreshSupportEmails")
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("syncFarmFreshSupportEmails").timeBased().everyMinutes(5).create();
}
