import { $, el } from "./dom.js?v=pwa-2";
import {
  authStatus, currentUser, onAuthChange, persistStorage, resetPassword, signIn, signOut, signUp,
} from "../storage/cloud-lists.js?v=pwa-2";

const BADGE_LABELS = {
  connected: "Connecté",
  offline: "Connecté · hors ligne",
  "signed-out": "Non connecté",
};

function setupBadge() {
  const badge = $("#cloud-badge");
  const update = (status = authStatus(), user = currentUser()) => {
    badge.dataset.state = status;
    $("#cloud-badge-label").textContent = BADGE_LABELS[status];
    const detail = status === "connected" ? `Connecté : ${user?.email || "compte Supabase"}`
      : status === "offline" ? `Session conservée (${user?.email || "compte Supabase"}), serveur injoignable pour l’instant`
        : "Non connecté : cliquez pour vous connecter";
    badge.title = detail;
    badge.setAttribute("aria-label", detail);
  };
  badge.onclick = () => {
    const panel = $("#lists-settings");
    panel.open = true;
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
    if (authStatus() === "signed-out") $("#cloud-email")?.focus({ preventScroll: true });
  };
  onAuthChange(update);
  update();
}

export function setupCloudLists(sync) {
  const container = $("#cloud-account");
  const message = (text) => { $("#cloud-status").textContent = text; };
  setupBadge();
  let shownUser = currentUser()?.id || null;
  onAuthChange((status, user) => {
    // Session ended elsewhere (other tab, revoked token): show the sign-in form.
    if ((user?.id || null) === shownUser) return;
    if (!user) {
      sync.stop();
      message("Session expirée. Reconnectez-vous pour reprendre la synchronisation.");
    }
    render();
  });
  // Back online or back to the app: sync right away instead of waiting 30 s.
  const resume = () => { if (currentUser()) sync.pull(); };
  window.addEventListener("online", resume);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") resume(); });

  function render() {
    const user = currentUser();
    shownUser = user?.id || null;
    if (user) {
      persistStorage();
      container.replaceChildren(
        el("p", { class: "cloud-user" }, `Connecté : ${user.email || "compte Supabase"}`),
        el("div", { class: "api-settings-actions" },
          el("button", { class: "button", id: "cloud-refresh" }, "Synchroniser"),
          el("button", { class: "button", id: "cloud-signout" }, "Se déconnecter"),
        ),
      );
      $("#cloud-refresh").onclick = () => sync.pull({ initial: true });
      $("#cloud-signout").onclick = async () => {
        sync.stop();
        shownUser = null; // manual sign-out: not reported as an expired session
        await signOut();
        message("Déconnecté. Les listes restent disponibles sur cet appareil.");
        render();
      };
      sync.start();
      return;
    }
    container.replaceChildren(
      el("label", {}, "E-mail", el("input", { id: "cloud-email", type: "email", autocomplete: "email" })),
      el("label", {}, "Mot de passe", el("input", { id: "cloud-password", type: "password", minlength: 6, autocomplete: "current-password" })),
      el("button", { class: "text-button", id: "cloud-forgot", type: "button" }, "Mot de passe oublié ?"),
      el("div", { class: "api-settings-actions" },
        el("button", { class: "button", id: "cloud-signin" }, "Se connecter"),
        el("button", { class: "button", id: "cloud-signup" }, "Créer un compte"),
      ),
    );
    async function authenticate(register) {
      const email = $("#cloud-email").value.trim();
      const password = $("#cloud-password").value;
      if (!email || password.length < 6) {
        message("Saisissez un e-mail et un mot de passe d’au moins 6 caractères.");
        return;
      }
      container.querySelectorAll("button").forEach((button) => { button.disabled = true; });
      try {
        const result = register ? await signUp(email, password) : await signIn(email, password);
        if (!result.access_token) {
          message("Compte créé. Confirmez l’e-mail reçu, puis connectez-vous.");
          render();
          return;
        }
        message("Connexion réussie. Synchronisation en cours…");
        if (shownUser !== currentUser()?.id) render();
      } catch (error) {
        message("Connexion impossible : " + error.message);
        container.querySelectorAll("button").forEach((button) => { button.disabled = false; });
      }
    }
    $("#cloud-forgot").onclick = async () => {
      const email = $("#cloud-email").value.trim();
      if (!email) {
        message("Saisissez votre e-mail pour recevoir un lien de réinitialisation.");
        return;
      }
      $("#cloud-forgot").disabled = true;
      try {
        await resetPassword(email);
        message("E-mail de réinitialisation envoyé. Vérifiez votre boîte de réception.");
      } catch (error) {
        message("Envoi impossible : " + error.message);
      } finally {
        $("#cloud-forgot").disabled = false;
      }
    };
    $("#cloud-signin").onclick = () => authenticate(false);
    $("#cloud-signup").onclick = () => authenticate(true);
  }

  render();
}
