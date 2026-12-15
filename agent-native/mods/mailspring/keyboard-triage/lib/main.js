const { React, Actions } = require("mailspring-exports");
const Palette = require("./palette");

let disposables = [];

function dispatch(command) {
  if (command === "keyboard-triage:compose") {
    Actions.composeNewBlankDraft();
    return;
  }
  const target = document.activeElement || document.body;
  target.dispatchEvent(new CustomEvent(command, { bubbles: true, cancelable: true }));
}

exports.activate = function activate() {
  disposables.push(
    AppEnv.commands.add(document.body, "keyboard-triage:toggle", () => {
      Actions.openModal({
        component: React.createElement(Palette, { dispatch }),
        height: 420,
        width: 440,
      });
    }),
  );
};

exports.deactivate = function deactivate() {
  disposables.forEach((d) => d.dispose());
  disposables = [];
};
