/**
 * FarmFresh Gmail -> Admin Support Inbox sync.
 * Add this file to a Google Apps Script project signed in as
 * farmfreshcontactsupport@gmail.com.
 *
 * Before running, set Script Properties:
 *   FARMFRESH_WORKER_URL = https://farmfresh-api.nishanthgangadhari666.workers.dev
 *   FARMFRESH_EMAIL_SYNC_SECRET = same secret configured in Cloudflare Worker
 */
const SUPPORT_EMAIL = "farmfreshcontactsupport@gmail.com";
const SYNC_LABEL = "FarmFresh-Synced";

function syncFarmFreshSupportEmails() {
  const props = PropertiesService.getScriptProperties();
  const workerUrl = (props.getProperty("FARMFRESH_WORKER_URL") || "").replace(/\/$/, "");
  const secret = props.getProperty("FARMFRESH_EMAIL_SYNC_SECRET") || "";
  if (!workerUrl || !secret) throw new Error("Set FARMFRESH_WORKER_URL and FARMFRESH_EMAIL_SYNC_SECRET in Script Properties.");

  let label = GmailApp.getUserLabelByName(SYNC_LABEL);
  if (!label) label = GmailApp.createLabel(SYNC_LABEL);
  const threads = GmailApp.search("to:" + SUPPORT_EMAIL + " -label:" + SYNC_LABEL, 0, 50);

  threads.forEach(thread => {
    let allSent = true;
    thread.getMessages().forEach(message => {
      const from = message.getFrom() || "";
      const to = message.getTo() || "";
      if (!to.toLowerCase().includes(SUPPORT_EMAIL) || from.toLowerCase().includes(SUPPORT_EMAIL)) return;

      const response = UrlFetchApp.fetch(workerUrl + "/support/email-ingest", {
        method: "post",
        contentType: "application/json",
        headers: { "X-FarmFresh-Mail-Secret": secret },
        payload: JSON.stringify({
          gmailMessageId: message.getId(),
          emailFrom: from,
          subject: message.getSubject() || "Email Support",
          message: (message.getPlainBody() || message.getSnippet() || "").slice(0, 10000),
          receivedAt: message.getDate().toISOString()
        }),
        muteHttpExceptions: true
      });
      const status = response.getResponseCode();
      if (status < 200 || status >= 300) {
        allSent = false;
        console.error("FarmFresh email sync failed for " + message.getId() + ": " + status + " " + response.getContentText());
      }
    });
    if (allSent) thread.addLabel(label);
  });
}

function installFarmFreshEmailSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === "syncFarmFreshSupportEmails")
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger("syncFarmFreshSupportEmails").timeBased().everyMinutes(5).create();
}
