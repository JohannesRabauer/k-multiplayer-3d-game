// Age rating (German law, § 5c JMStV: clearly visible before the game starts), Impressum and privacy.
// The same file in every small game; the values are on the script tag. It must be the first script of the page:
// it holds back animation frames and key presses, so the game starts when the player continues.
// data-age: 0, 6, 12, 16 or 18; data-de / data-en: main reasons; data-privacy: another privacy page than the general one.
// From 16 up, German law also asks for a protection of children: the game then starts only from 22:00 to 6:00 German time.
(() => {
  const {
    age,
    de = "",
    en = "",
    privacy = "https://rabauer.dev/datenschutz/"
  } = document.currentScript.dataset;
  const german = (navigator.language || "de").toLowerCase().startsWith("de");
  const hour = () =>
    Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        hourCycle: "h23",
        timeZone: "Europe/Berlin"
      }).format(new Date())
    );
  const tooEarly = () => Number(age) >= 16 && hour() >= 6 && hour() < 22;

  const realFrame = window.requestAnimationFrame.bind(window),
    realCancel = window.cancelAnimationFrame.bind(window);
  const waiting = new Map();
  let open = true,
    next = -1;
  window.requestAnimationFrame = (f) => {
    if (!open) return realFrame(f);
    waiting.set(next, f);
    return next--;
  };
  window.cancelAnimationFrame = (id) => {
    if (!waiting.delete(id)) realCancel(id);
  };

  const host = document.createElement("div");
  host.id = "legal-notice";
  host.style.cssText = "position:fixed;inset:0;z-index:2147483647";
  const root = host.attachShadow({ mode: "open" });
  const label =
    age === "0"
      ? german
        ? "Ohne Altersbeschränkung"
        : "All ages"
      : german
        ? `Ab ${age} Jahren`
        : `Ages ${age}+`;
  root.innerHTML = `<style>
    .page { position: absolute; inset: 0; display: grid; place-items: center; overflow: auto; padding: 16px; box-sizing: border-box; background: #12141d; color: #f4f4f6; font: 17px/1.5 system-ui, sans-serif; text-align: center; touch-action: manipulation; }
    h1 { margin: 0 0 14px; font-size: 21px; font-weight: 600; } p { margin: 0 0 14px; }
    b { display: inline-block; padding: 6px 16px; border-radius: 8px; background: #fff; color: #12141d; font-size: 24px; }
    button { min-height: 48px; padding: 0 32px; border: 0; border-radius: 10px; background: #ffc94d; color: #12141d; font: 600 18px system-ui, sans-serif; cursor: pointer; }
    button:focus-visible, a:focus-visible { outline: 3px solid #fff; outline-offset: 3px; }
    a { display: inline-block; padding: 8px; color: #ffd98a; } small { font-size: 14px; color: #c3c6d1; }
  </style><div class="page" role="dialog" aria-modal="true" aria-labelledby="t"><div><h1 id="t"></h1><p><b>${label}</b></p>
    <p><span id="why"></span><br><small>${german ? "Einstufung durch den Anbieter" : "Rated by the provider"}</small></p>
    <p id="go"></p><a href="https://rabauer.dev/impressum/" target="_blank" rel="noopener">Impressum</a> <a id="pv" target="_blank" rel="noopener">${german ? "Datenschutz" : "Privacy"}</a></div></div>`;
  root.getElementById("t").textContent = document.title;
  root.getElementById("why").textContent = german ? de : en;
  root.getElementById("pv").href = privacy;

  const keys = ["keydown", "keyup", "keypress"];
  const hold = (e) => {
    if (e.composedPath()[0] === host || host.contains(e.target)) {
      e.stopImmediatePropagation();
      return;
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    button?.focus();
  };
  const shield = [
    "pointerdown",
    "pointerup",
    "pointermove",
    "mousedown",
    "mouseup",
    "mousemove",
    "touchstart",
    "touchmove",
    "touchend",
    "click",
    "wheel"
  ];
  const start = () => {
    if (tooEarly()) return;
    open = false;
    for (const k of keys) window.removeEventListener(k, hold, true);
    host.remove();
    const now = [...waiting.values()];
    waiting.clear();
    now.forEach(realFrame);
  };
  let button = null;
  if (tooEarly())
    root.getElementById("go").textContent = german
      ? "Aus Gründen des Jugendschutzes nur von 22 bis 6 Uhr spielbar."
      : "To protect minors, playable only from 10 pm to 6 am German time.";
  else {
    button = document.createElement("button");
    button.type = "button";
    button.textContent = german ? "Weiter" : "Continue";
    button.addEventListener("click", start);
    root.getElementById("go").append(button);
  }
  // nothing done on the notice reaches the game
  for (const type of shield)
    host.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  for (const k of keys) window.addEventListener(k, hold, true);
  document.documentElement.append(host);
  button?.focus({ preventScroll: true });
})();
