import { commandName, recoveryCode } from "./login/facts.js";

/**
 * What somebody else did to an account (src/auth/ownerNotices.ts), at the top of every page until this person has read
 * it. Names come from people, so every word goes in as text.
 */
const time = (ts) => {
  const when = new Date(ts);
  return `${when.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, ${when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};

function how({ kind, osUser, by, codesLeft }) {
  if (codesLeft !== undefined) return `with a spare code, in a terminal on the computer that keeps this workspace (computer account: ${osUser}). Spare codes left: ${codesLeft}.`;
  if (kind === "phone-linked") return "on the page for signing in.";
  if (osUser === undefined) return `by ${by} on the Users page.`;
  return by === undefined ? `with the amc command on the computer that keeps this workspace (computer account: ${osUser}).`
    : `by ${by} with the amc command (computer account: ${osUser}).`;
}

/** Comes first: a new password and a new list of codes do not stop somebody who can still open the vault. A running AMC cannot open it with the old passphrase. */
const closeTheVault = "change its passphrase there: amc vault passphrase. Then start AMC again: amc down, amc up.";

function whatToDo({ kind, username, by, codesLeft }, { mine, owner }) {
  if (kind === "new-password" && mine && by !== undefined) return `${by} knows this password. To choose your own, open Your profile and press Change it beside Your password. You did not ask for it? Talk to somebody else in charge.`;
  if (kind === "step-off" && mine) return `Your old phone and recovery codes do not count any more. To link a new phone, open Your profile and press Add a second step. You did not ask for it? Talk to ${by} in person.`;
  if (kind === "step-off") return `You did not expect this? Ask ${by} or ${username} in person.`;
  if (kind === "phone-linked") return `From now on AMC asks ${username} for six numbers at the sign-in. You have nothing to do.`;
  if (!owner) return `${mine ? "" : "You are not an owner here any more. "}You did not expect this? Talk to an owner in person.`;
  if (kind === "new-password" && mine) return `Was that not you? Then somebody has your spare codes and can open the vault on that computer. First ${closeTheVault} ${codesLeft > 0
    ? 'After that sign in, choose "Use a recovery code" at the second step and link your phone again. You get eight new codes. Then set' : "After that set"} a new password: amc user password ${commandName(username)}.`;
  if (kind === "new-password" && codesLeft !== undefined) return `Did ${username} not do this? Then somebody has the spare codes of ${username} and can open the vault on that computer. First ${closeTheVault} `
    + `After that open Users, press New password beside ${username} and tell ${username} the new one in person. ${codesLeft > 0
    ? `The other spare codes of ${username} still work. So ${username} signs in, chooses "Use a recovery code" at the second step and links the phone again. ` : ""}You cannot reach ${username}? Take out switches the account off for good.`;
  if (kind === "new-password") return `You did not expect this? Ask ${username} in person. ${by} knows the new password until ${username} changes it.`;
  if (kind === "new-owner") return "An owner can approve, sign and change every account. You did not expect this? Open Users: Change role takes the owner role away, Take out switches the account off for good. Whoever did this can open the vault on that computer. So " + closeTheVault;
  if (kind === "owner-gone") return "You did not expect this? Open Users and look at who the owners are.";
  return "Open Users and look at this account.";
}

/** What happened, when and how, and what to do about it, in the words for this reader. */
export function noticeWords(notice, me) {
  if (notice.kind === "chat-link") return {
    title: "A chat link was used on this computer", line: time(notice.ts),
    todo: "If you did not open Chat, check who has access to this computer account."
  };
  const mine = notice.username === me.username, name = notice.username;
  const title = notice.kind === "new-password" ? `A new password was set for ${mine ? "you" : name}`
    : notice.kind === "new-owner" ? `${name} is an owner now`
    : notice.kind === "owner-gone" ? (mine ? "You are not an owner here any more" : `${name} is not an owner any more`)
    : notice.kind === "phone-linked" ? `${name} linked a phone`
    : notice.kind === "step-off" ? `The second step of ${mine ? "your account" : name} is off`
    : `Something changed for the account ${name}`;
  return { title, line: `${time(notice.ts)}, ${how(notice)}`, todo: whatToDo(notice, { mine, owner: (me.roles || []).includes("OWNER") }) };
}

/** What the owner reads after setting a new password for somebody else on the Users page. */
export const passwordSavedText = (name, isOwner) => `New password saved for ${name}. Every sign-in of ${name} has ended. Tell ${name} the password in person. You know it too until ${name} changes it.${isOwner
  ? ` Does somebody else have the spare codes of ${name}? They still work until ${name} signs in, chooses "Use a recovery code" at the second step and links the phone again. ${recoveryCode}` : ""}`;

/** Every notice this person has not read, newest first, with one button. `read(times)` tells AMC which ones stood here. */
export function showOwnerNotices(me, read, doc = document) {
  if (!me || doc.body?.dataset.page === "login") return;
  doc.getElementById?.("ownerNotices")?.remove();
  const notices = me.ownerNotices ?? [], main = notices.length > 0 && doc.querySelector("main");
  if (!main) return;
  const add = (parent, tag, text) => {
    const node = doc.createElement(tag);
    node.textContent = text;
    parent.appendChild(node);
    return node;
  };
  const box = doc.createElement("section");
  box.id = "ownerNotices";
  box.className = "card banner shell-notice";
  box.setAttribute("aria-labelledby", "ownerNoticesTitle");
  add(box, "h2", notices.length === 1 ? "An account changed" : "Accounts changed").id = "ownerNoticesTitle";
  for (const notice of notices) {
    const words = noticeWords(notice, me);
    add(box, "h3", words.title);
    add(box, "p", words.line);
    add(box, "p", words.todo);
  }
  const button = add(box, "button", "I have read it"), problem = add(box, "p", "");
  button.type = "button";
  problem.setAttribute("role", "alert");
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await read(notices.map((notice) => notice.ts));
      box.remove();
    } catch {
      button.disabled = false;
      problem.textContent = "AMC could not save that you read this. The notice comes back on the next page.";
    }
  });
  main.insertBefore(box, main.firstChild);
}
