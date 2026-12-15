const { React, Actions } = require("mailspring-exports");
const { filterCommands } = require("./commands");

class Palette extends React.Component {
  static displayName = "KeyboardTriagePalette";

  constructor(props) {
    super(props);
    this.state = { query: "", index: 0 };
  }

  componentDidMount() {
    if (this._input) this._input.focus();
  }

  _run(entry) {
    if (!entry) return;
    Actions.closeModal();
    setTimeout(() => this.props.dispatch(entry.command), 0);
  }

  _onKeyDown = (event) => {
    const matches = filterCommands(this.state.query);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.setState({ index: Math.min(this.state.index + 1, matches.length - 1) });
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      this.setState({ index: Math.max(this.state.index - 1, 0) });
    } else if (event.key === "Enter") {
      event.preventDefault();
      this._run(matches[this.state.index]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      Actions.closeModal();
    }
  };

  render() {
    const matches = filterCommands(this.state.query);
    return React.createElement(
      "div",
      { className: "keyboard-triage", role: "dialog", "aria-label": "Mail actions" },
      React.createElement("input", {
        ref: (el) => (this._input = el),
        className: "keyboard-triage-input",
        placeholder: "Type an action",
        value: this.state.query,
        onChange: (event) => this.setState({ query: event.target.value, index: 0 }),
        onKeyDown: this._onKeyDown,
      }),
      React.createElement(
        "div",
        { className: "keyboard-triage-list", role: "listbox" },
        matches.length === 0
          ? React.createElement("div", { className: "keyboard-triage-empty" }, "No matching action")
          : matches.map((entry, i) =>
              React.createElement(
                "div",
                {
                  key: entry.command,
                  role: "option",
                  "aria-selected": i === this.state.index,
                  className: "keyboard-triage-row" + (i === this.state.index ? " selected" : ""),
                  onMouseEnter: () => this.setState({ index: i }),
                  onClick: () => this._run(entry),
                },
                React.createElement("span", { className: "label" }, entry.label),
                React.createElement("span", { className: "hint" }, entry.hint),
              ),
            ),
      ),
    );
  }
}

module.exports = Palette;
