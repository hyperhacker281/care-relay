// One request, shown as a sequence of agent-to-agent hand-offs.
// This page illustrates the protocol with fixed synthetic messages. The actual site
// workflows are available in /hub/ and the ten provider folders, not simulated here.
(() => {
  "use strict";

  const NODES = {
    hub: {label: ["Patient hub"], glyph: "CR", x: 380, y: 323},
    registry: {label: ["Care Registry"], glyph: "✓", x: 380, y: 72},
    hospital: {label: ["General", "Hospital"], glyph: "+", x: 590, y: 136},
    clinic: {label: ["Family Clinic"], glyph: "+", x: 670, y: 302},
    lab: {label: ["Clearpath", "Diagnostics"], glyph: "⌁", x: 621, y: 482},
    insurer: {label: ["Health Mutual"], glyph: "§", x: 473, y: 576},
    bloodbank: {label: ["Blood Centre"], glyph: "◆", x: 263, y: 566},
    donors: {label: ["Donor Circle"], glyph: "♥", x: 107, y: 455},
    "pharmacy-linden": {label: ["Linden", "Pharmacy"], glyph: "Rx", x: 82, y: 284},
    "pharmacy-oakfield": {label: ["Oakfield", "24h Pharmacy"], glyph: "Rx", x: 129, y: 124},
    "pharmacy-harbour": {label: ["Harbourside", "Chemist"], glyph: "Rx", x: 249, y: 62},
  };

  const names = {
    hub: "Care coordinator", registry: "Registry agent", hospital: "Hospital agent",
    clinic: "Clinic agent", lab: "Lab agent", insurer: "Insurer agent",
    bloodbank: "Blood Centre agent", donors: "Donor Circle agent",
    "pharmacy-linden": "Linden agent", "pharmacy-harbour": "Harbourside agent",
    "pharmacy-oakfield": "Oakfield agent",
  };

  const STEPS = [
    {act: 1, from: "hub", to: "registry", text: "Check Maria’s CareID and confirm which organisations may answer this request.", result: "Verified · records:read · no password leaves the page"},
    {act: 2, from: "hub", to: "hospital", text: "Who can assess chest pain today? Return public departments and free slots only.", result: "Cardiology · 09:00 today · Dr Kofi Mensah"},
    {act: 2, from: "hub", to: "clinic", text: "Find Maria’s repeatable prescription and her upcoming medicine review.", result: "WS-RX-N3W1 · visit WS-V-6R2N"},
    {act: 3, from: "clinic", to: "registry", text: "Request diabetes, current medicine and HbA1c for this visit—nothing else.", result: "Maria approves GR-7K2QXM · expires in 24h"},
    {act: 4, from: "clinic", to: "lab", text: "Send the permitted diagnostic order. Return a fasting visit and preparation.", result: "Lipid profile · fasting · 08:00 next available"},
    {act: 4, from: "lab", to: "hub", text: "Release the existing HbA1c report to the patient’s own record copies.", result: "CPD-RP-9N2X · flagged for clinician discussion"},
    {act: 5, from: "hub", to: "pharmacy-oakfield", text: "Public stock check: can the overnight pharmacy cover the medicine list?", result: "In stock now · emergency supply available"},
    {act: 5, from: "hub", to: "pharmacy-harbour", text: "Compare the same list, then prepare the chosen home-delivery option.", result: "Atorvastatin 20 mg ×28 · delivery window held"},
    {act: 5, from: "hub", to: "pharmacy-linden", text: "Check the independent pharmacy too, including compounding and counselling.", result: "Third quote · interaction review belongs to pharmacist"},
    {act: 6, from: "hospital", to: "bloodbank", text: "Check A+ component stock for the hospital’s booked procedure pathway.", result: "Stock checked · hospitals see units, never donor identity"},
    {act: 6, from: "bloodbank", to: "donors", text: "If stocks run low, tell eligible nearby donors that a donation visit is open.", result: "Eligible donors notified · no patient details shared"},
    {act: 7, from: "hospital", to: "insurer", text: "Ask Meridian whether this service needs pre-approval under Maria’s plan.", result: "PA-26-0099 pending · benefits and limits returned"},
    {act: 8, from: "insurer", to: "hub", text: "Return the decision to one patient view: visit, tests, prescriptions, grant and claim basket.", result: "One timeline · one sharing log · patient stays in control"},
  ];

  const svg = document.getElementById("network-svg");
  const play = document.getElementById("relay-play");
  const next = document.getElementById("relay-next");
  const reset = document.getElementById("relay-reset");
  const shell = document.querySelector(".relay-shell");
  const transcript = document.getElementById("transcript");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const packet = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  let current = -1;
  let playing = false;
  let generation = 0;
  let started = false;

  /**
   * @param {string} name
   * @param {object} attributes
   * @param {string} text
   * @return {SVGElement}
   */
  function element(name, attributes = {}, text = "") {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
    if (text) node.textContent = text;
    return node;
  }

  /** Draw the quiet permanent network before any message moves. */
  function drawMap() {
    const ring = element("ellipse", {cx: 380, cy: 320, rx: 278, ry: 244, class: "net-ring"});
    svg.appendChild(ring);
    Object.entries(NODES).forEach(([key, node]) => {
      if (key === "hub") return;
      const edge = element("path", {d: `M380 323 L${node.x} ${node.y}`, class: "net-edge", id: `edge-${key}`});
      svg.appendChild(edge);
    });
    Object.entries(NODES).forEach(([key, node]) => {
      const group = element("g", {class: `net-node${key === "hub" ? " hub" : ""}`, id: `node-${key}`, transform: `translate(${node.x} ${node.y})`});
      group.appendChild(element("circle", {r: key === "hub" ? 54 : 36, class: "node-disc"}));
      const glyph = element("text", {y: key === "hub" ? 7 : 8, class: "node-glyph"}, node.glyph);
      group.appendChild(glyph);
      const offset = key === "hub" ? 78 : 58;
      node.label.forEach((line, index) => {
        group.appendChild(element("text", {y: offset + index * 17}, line));
      });
      svg.appendChild(group);
    });
    packet.setAttribute("id", "packet");
    packet.setAttribute("r", "8");
    svg.appendChild(packet);
  }

  /**
   * A gentle curve from one agent to another.
   *
   * @param {string} from
   * @param {string} to
   * @return {string} An SVG path.
   */
  function route(from, to) {
    const a = NODES[from];
    const b = NODES[to];
    const bend = from === "hub" || to === "hub" ? 0 : 35;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.max(1, Math.hypot(dx, dy));
    const cx = mx - (dy / length) * bend;
    const cy = my + (dx / length) * bend;
    return `M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`;
  }

  /** Show the eight-part chapter attached to this message. */
  function markChapter(act) {
    document.querySelectorAll("#chapter-strip li").forEach((item) => {
      item.classList.toggle("active", Number(item.dataset.act) === act);
    });
  }

  /** Draw this step immediately; animate only its packet when motion is welcome. */
  function renderStep(index) {
    const step = STEPS[index];
    const thisGeneration = generation;
    current = index;
    document.querySelectorAll(".net-node").forEach((node) => node.classList.remove("active"));
    document.getElementById(`node-${step.from}`).classList.add("active");
    document.getElementById(`node-${step.to}`).classList.add("active");
    document.querySelectorAll(".moving-edge").forEach((edge) => edge.remove());
    const edge = element("path", {d: route(step.from, step.to), class: "net-edge active moving-edge"});
    svg.insertBefore(edge, document.getElementById("node-hub"));
    document.getElementById("step-now").textContent = String(index + 1).padStart(2, "0");
    document.getElementById("caption-from").textContent = `${names[step.from]} → ${names[step.to]}`;
    document.getElementById("caption-text").textContent = step.text;
    document.getElementById("relay-status").textContent = `Part ${step.act} of 8 · ${document.querySelector(`[data-act="${step.act}"] strong`).textContent}`;
    markChapter(step.act);
    document.querySelectorAll(".progress-tick").forEach((tick, tickIndex) => {
      tick.classList.toggle("done", tickIndex < index);
      tick.classList.toggle("current", tickIndex === index);
    });

    if (index === 0) document.getElementById("transcript-empty")?.remove();
    const item = document.createElement("li");
    item.className = "message";
    const routeLine = document.createElement("div");
    routeLine.className = "message-route";
    routeLine.textContent = `${String(index + 1).padStart(2, "0")}  ${names[step.from]}  →  ${names[step.to]}`;
    const text = document.createElement("p");
    text.textContent = step.text;
    const result = document.createElement("span");
    result.className = "message-result";
    result.textContent = `↳ ${step.result}`;
    item.append(routeLine, text, result);
    transcript.appendChild(item);
    transcript.scrollTo({top: transcript.scrollHeight, behavior: reduced.matches ? "auto" : "smooth"});

    if (reduced.matches) {
      packet.setAttribute("opacity", "0");
      return Promise.resolve();
    }
    const point = edge.getPointAtLength(0);
    packet.setAttribute("cx", point.x);
    packet.setAttribute("cy", point.y);
    packet.setAttribute("opacity", "1");
    const pathLength = edge.getTotalLength();
    return new Promise((resolve) => {
      const start = performance.now();
      const duration = 850;
      const move = (now) => {
        if (generation !== thisGeneration) {
          resolve();
          return;
        }
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        const position = edge.getPointAtLength(pathLength * eased);
        packet.setAttribute("cx", position.x);
        packet.setAttribute("cy", position.y);
        if (progress < 1) requestAnimationFrame(move);
        else resolve();
      };
      requestAnimationFrame(move);
    });
  }

  /**
   * @param {number} ms
   * @param {number} token
   * @return {Promise<boolean>} False if playback changed while waiting.
   */
  function wait(ms, token) {
    return new Promise((resolve) => setTimeout(() => resolve(generation === token), ms));
  }

  /** Stop, but preserve the current place in the story. */
  function pause() {
    playing = false;
    shell.classList.remove("is-playing");
    play.innerHTML = `${current < 0 ? "Play the relay" : "Continue"} <span aria-hidden="true">▶</span>`;
  }

  /** Play from here to the end, or replay after a complete run. */
  async function run() {
    if (current >= STEPS.length - 1) clear();
    if (playing) return;
    playing = true;
    const token = ++generation;
    shell.classList.add("is-playing");
    play.innerHTML = `Pause <span aria-hidden="true">Ⅱ</span>`;
    while (playing && current < STEPS.length - 1 && generation === token) {
      await renderStep(current + 1);
      if (!(await wait(reduced.matches ? 1600 : 2450, token))) return;
    }
    if (current >= STEPS.length - 1 && generation === token) {
      pause();
      play.innerHTML = `Replay the relay <span aria-hidden="true">↻</span>`;
      document.getElementById("relay-status").textContent = "Complete · every organisation has answered";
    }
  }

  /** Restore the quiet map. */
  function clear() {
    generation += 1;
    current = -1;
    pause();
    play.innerHTML = `Play the relay <span aria-hidden="true">▶</span>`;
    transcript.replaceChildren();
    const empty = document.createElement("li");
    empty.className = "transcript-empty";
    empty.id = "transcript-empty";
    empty.textContent = "Each hand-off will appear here, with the request and the result.";
    transcript.appendChild(empty);
    document.querySelectorAll(".net-node.active, .moving-edge").forEach((node) => {
      node.classList.remove("active");
      if (node.classList.contains("moving-edge")) node.remove();
    });
    document.querySelectorAll("#chapter-strip li").forEach((item) => item.classList.remove("active"));
    document.querySelectorAll(".progress-tick").forEach((tick) => tick.classList.remove("done", "current"));
    packet.setAttribute("opacity", "0");
    document.getElementById("step-now").textContent = "00";
    document.getElementById("caption-from").textContent = "Patient";
    document.getElementById("caption-text").textContent = "Press play to watch Maria’s request move through the network.";
    document.getElementById("relay-status").textContent = "Ready to follow the request";
  }

  drawMap();
  const track = document.getElementById("progress-track");
  STEPS.forEach(() => track.appendChild(Object.assign(document.createElement("span"), {className: "progress-tick"})));
  play.addEventListener("click", () => (playing ? pause() : run()));
  next.addEventListener("click", async () => {
    pause();
    generation += 1;
    if (current < STEPS.length - 1) await renderStep(current + 1);
  });
  reset.addEventListener("click", clear);
  document.querySelectorAll("#chapter-strip li").forEach((item) => {
    item.querySelector("button").addEventListener("click", () => {
      clear();
      const index = STEPS.findIndex((step) => step.act === Number(item.dataset.act));
      if (index >= 0) renderStep(index);
    });
  });
  document.getElementById("grant-approve").addEventListener("click", (event) => {
    event.currentTarget.disabled = true;
    event.currentTarget.textContent = "Approved for this visit";
    document.getElementById("grant-result").textContent = "GR-7K2QXM approved · three items · expires tomorrow at 09:00.";
  });

  // Start when the map actually enters view, once. Scrolling away pauses politely;
  // reduced-motion visitors get the same story entirely under their own control.
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting && !started && !reduced.matches) {
        started = true;
        run();
      } else if (!entry.isIntersecting && playing) {
        pause();
      }
    });
  }, {threshold: 0.3});
  observer.observe(shell);
})();
