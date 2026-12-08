(() => {
  const STORAGE_KEY = "lattice-theme";
  const root = document.documentElement;
  const themeButtons = document.querySelectorAll("[data-theme-choice]");

  function applyTheme(choice) {
    const valid = choice === "light" || choice === "dark" ? choice : "auto";
    if (valid === "auto") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", valid);
    }
    themeButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-theme-choice") === valid));
    });
  }

  let saved = "auto";
  try {
    saved = localStorage.getItem(STORAGE_KEY) || "auto";
  } catch {
    saved = "auto";
  }
  applyTheme(saved);

  themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const choice = btn.getAttribute("data-theme-choice") || "auto";
      try {
        localStorage.setItem(STORAGE_KEY, choice);
      } catch {
        // Ignore storage errors in private browsing.
      }
      applyTheme(choice);
    });
  });

  // Mobile navigation drawer
  const header = document.querySelector(".site-header");
  const toggle = document.querySelector("[data-menu-toggle]");
  const nav = document.querySelector("[data-site-nav]");
  if (header && toggle && nav) {
    const setOpen = (open) => {
      header.classList.toggle("nav-open", open);
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
    };
    toggle.addEventListener("click", () => setOpen(!header.classList.contains("nav-open")));
    nav.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setOpen(false);
    });
  }

  // Copy buttons
  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", async () => {
      const selector = button.getAttribute("data-copy");
      const source = selector ? document.querySelector(selector) : null;
      if (!source) return;
      try {
        await navigator.clipboard.writeText((source.textContent || "").trim());
        button.textContent = "Copied";
      } catch {
        button.textContent = "Select manually";
      }
      window.setTimeout(() => {
        button.textContent = "Copy";
      }, 1400);
    });
  });

  // Accessible tabs with ArrowLeft / ArrowRight / Home / End support
  document.querySelectorAll("[data-tabs]").forEach((container) => {
    const buttons = Array.from(container.querySelectorAll('[role="tab"]'));
    const activate = (target, focus) => {
      buttons.forEach((btn) => {
        const selected = btn === target;
        btn.setAttribute("aria-selected", String(selected));
        btn.setAttribute("tabindex", selected ? "0" : "-1");
        const panelId = btn.getAttribute("aria-controls");
        const panel = panelId ? document.getElementById(panelId) : null;
        if (panel) panel.hidden = !selected;
      });
      if (focus) target.focus();
    };

    buttons.forEach((btn, idx) => {
      btn.addEventListener("click", () => activate(btn, false));
      btn.addEventListener("keydown", (event) => {
        if (event.key === "ArrowRight") {
          event.preventDefault();
          activate(buttons[(idx + 1) % buttons.length], true);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          activate(buttons[(idx - 1 + buttons.length) % buttons.length], true);
        } else if (event.key === "Home") {
          event.preventDefault();
          activate(buttons[0], true);
        } else if (event.key === "End") {
          event.preventDefault();
          activate(buttons[buttons.length - 1], true);
        }
      });
    });
  });
})();
