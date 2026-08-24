Object.defineProperty(Math, "random", {
  configurable: false,
  value() {
    return 0.5;
  },
  writable: false,
});
