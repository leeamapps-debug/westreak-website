// WeStreak waiting list (westreakapp.com). Sends the sign-up form on the home page to EmailOctopus without leaving
// the page, and reports back in the form's live region. It talks only to the address in the form's action attribute,
// sends no cookies (credentials omitted) and keeps nothing in the browser. Without JavaScript the browser posts the
// form to the same address itself. The three fields are the ones the official EmailOctopus form sends.
(function () {
  "use strict";
  var form = document.getElementById("waiting-list-form");
  if (!form || !window.fetch || !window.URLSearchParams) return;
  var fields = form.querySelector(".waitlist-fields");
  var email = document.getElementById("waitlist-email");
  var consent = document.getElementById("waitlist-consent");
  var button = form.querySelector("button[type=submit]");
  var status = document.getElementById("waitlist-status");
  var HP_NAME = "hpc4b27b6e-eb38-11e9-be00-06b4694bee2a";
  var messages = {
    success: "Thanks for joining. Check your inbox to confirm your email address.",
    sending: "Joining the waiting list.",
    missingEmail: "Please type your email address.",
    badEmail: "That email address doesn't look right. Please check it and try again.",
    noTick: "Please tick the box to confirm you're 18 or over and happy for us to email you.",
    bot: "Sorry, that looked like an automatic submission and was not sent.",
    invalid: "Sorry, EmailOctopus could not accept that. Please check your email address and try again.",
    list: "Sorry, the waiting list is not available right now. Please email info@leeamapplications.com instead.",
    network: "Sorry, we could not reach the waiting list. Please check your connection and try again."
  };

  // Our own messages below replace the browser's validation bubbles.
  form.noValidate = true;

  function say(text, isError, focusTarget) {
    status.textContent = text;
    if (isError) {
      status.classList.add("error");
    } else {
      status.classList.remove("error");
    }
    if (focusTarget) focusTarget.focus();
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var address = email.value.trim();
    if (!address) return say(messages.missingEmail, true, email);
    if (!/\S+@\S+\.\S+/.test(address)) return say(messages.badEmail, true, email);
    if (!consent.checked) return say(messages.noTick, true, consent);

    var body = new URLSearchParams();
    body.set("field_0", address);
    body.set(HP_NAME, form.elements[HP_NAME] ? form.elements[HP_NAME].value : "");
    body.set("consent", "on");

    button.disabled = true;
    say(messages.sending, false);
    fetch(form.action, { method: "POST", mode: "cors", cache: "no-cache", credentials: "omit", body: body })
      .then(function (response) { return response.json(); })
      .then(function (data) {
        if (data && data.success) {
          fields.hidden = true;
          say(messages.success, false, status);
          return;
        }
        var code = data && data.error && data.error.code;
        button.disabled = false;
        say(code === "BOT_SUBMISSION" ? messages.bot : code === "INVALID_LIST" ? messages.list : messages.invalid, true, status);
      })
      .catch(function () {
        button.disabled = false;
        say(messages.network, true, status);
      });
  });
}());
