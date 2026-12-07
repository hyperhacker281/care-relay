/**
 * Staff panel for document requests from patients (provider threads). A patient asks for a
 * document in the patient hub; the registry relays it here. The panel lists the requests the
 * server received, signed, on threads/inbox, and replies to an open one with a file: the
 * server signs it and sends it back to the registry, into the patient's own thread. The same file serves the clinic,
 * the hospital and the lab pages; each passes its own staff call.
 */
export class ThreadsPanel {
  static MIMES = ["application/pdf", "image/png", "image/jpeg"];

  /**
   * :param doc: The document.
   * :param call: (method, path, body?) => a promise of the server's answer, or null when
   *   staff are not signed in.
   */
  constructor(doc, call) {
    this.doc = doc;
    this.call = call;
  }

  start() {
    const button = this.doc.getElementById("threads-load");
    if (button) {
      button.addEventListener("click", () => this.load());
    }
  }

  el(tag, text = "", className = "") {
    const node = this.doc.createElement(tag);
    node.textContent = text;
    if (className) {
      node.className = className;
    }
    return node;
  }

  say(text) {
    this.doc.getElementById("threads-msg").textContent = text;
  }

  async ask(method, path, body) {
    try {
      const answer = await this.call(method, path, body);
      return answer || {ok: false, reason: "Sign in with the staff code first."};
    } catch (error) {
      return {ok: false, reason: "The server could not be reached. Try again shortly."};
    }
  }

  async load() {
    const answer = await this.ask("GET", "staff/threads");
    if (!answer.ok) {
      this.say(answer.reason);
      return answer;
    }
    const open = answer.threads.filter((t) => t.status === "open").length;
    this.say(`${open} open request${open === 1 ? "" : "s"} · ${answer.threads.length} in all`);
    const items = answer.threads.map((t) => this.item(t));
    if (!items.length) {
      const empty = this.doc.createElement("li");
      empty.textContent = "No document requests yet.";
      empty.className = "empty";
      items.push(empty);
    }
    this.doc.getElementById("threads-list").replaceChildren(...items);
    return answer;
  }

  item(thread) {
    const li = this.el("li", "", `thread thread-${thread.status}`);
    li.append(this.el("strong", `${thread.subject} · ${thread.patientId}`), this.el("span", ` ${thread.body} (${thread.ref})`, "hint"));
    if (thread.status !== "open") {
      li.append(this.el("span", ` · answered${thread.reply ? `: ${thread.reply}` : ""}`, "hint"));
      return li;
    }
    const file = this.el("input");
    file.type = "file";
    file.accept = ".pdf,.png,.jpg,.jpeg";
    file.setAttribute("aria-label", `Document for ${thread.ref}`);
    const note = this.el("input");
    note.type = "text";
    note.maxLength = 1000;
    note.placeholder = "Note (optional)";
    note.setAttribute("aria-label", `Note for ${thread.ref}`);
    const send = this.el("button", "Reply with document", "small");
    send.type = "button";
    send.addEventListener("click", () => this.reply(thread, file, note));
    li.append(file, note, send);
    return li;
  }

  static async base64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(text);
  }

  async reply(thread, fileInput, noteInput) {
    const file = fileInput.files && fileInput.files[0];
    if (!file || !ThreadsPanel.MIMES.includes(file.type) || file.size > 5 * 1024 * 1024) {
      this.say("Choose a PDF, PNG or JPEG of at most 5 MB.");
      return null;
    }
    this.say(`Sending ${file.name}…`);
    const answer = await this.ask("POST", `staff/threads/${thread.id}/reply`, {body: noteInput.value.trim(), document: {title: file.name, mime: file.type, dataBase64: await ThreadsPanel.base64(file)}});
    if (!answer.ok) {
      this.say(answer.reason);
      return answer;
    }
    await this.load();
    this.say(`Reply to ${thread.ref} sent, signed, to the patient's thread.`);
    return answer;
  }
}
