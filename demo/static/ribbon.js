// A quiet way back from any provider site to the complete CareRelay network.
// The provider pages themselves are the original designs; this is only a small demo hint.
(() => {
  const link = document.createElement("a");
  link.className = "cr-demo-ribbon";
  link.href = "/";
  link.setAttribute("aria-label", "Back to the CareRelay network and walkthrough");
  link.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6-6 6 6 6M4 12h16"/></svg><span><strong>CareRelay</strong><small>Back to the network</small></span>`;
  document.body.appendChild(link);
})();
