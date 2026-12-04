"""Terminal helpers shared by the Project Brain onboarding tools (Python 3.9+, standard library only)."""
import os, sys

def _use_color(no_color_flag=False):
    if no_color_flag or "NO_COLOR" in os.environ: return False
    if os.environ.get("FORCE_COLOR", "") not in ("", "0"): return True      # for recordings and CI logs that understand ANSI
    return sys.stdout.isatty() and os.environ.get("TERM", "") != "dumb"

class UI:
    def __init__(self, no_color=False, assume_yes=False):
        self.color = _use_color(no_color)
        self.tty = (sys.stdin.isatty() and sys.stdout.isatty()) or os.environ.get("PB_FORCE_INTERACTIVE") == "1"   # the variable lets scripted runs answer the prompts
        self.yes = assume_yes
        self.results = []          # (status, text) for the final summary

    def _c(self, code, s):
        return "\033[%sm%s\033[0m" % (code, s) if self.color else s

    def title(self, s):   print("\n" + self._c("1;36", s) + "\n" + self._c("2", "-" * len(s)))
    def step(self, n, total, s):  print("\n" + self._c("1", "[%d/%d] %s" % (n, total, s)))
    def ok(self, s):      print("  " + self._c("32", "✔" if self.color else "ok") + "  " + s); self.results.append(("ok", s))
    def reuse(self, s):   print("  " + self._c("36", "=" if self.color else "reused") + "  " + s); self.results.append(("reused", s))
    def info(self, s):    print("  " + self._c("2", s))
    def warn(self, s):    print("  " + self._c("33", "!" if self.color else "warning") + "  " + s); self.results.append(("warn", s))
    def fail(self, s):    print("  " + self._c("31", "✘" if self.color else "error") + "  " + s, file=sys.stderr); self.results.append(("fail", s))

    def ask(self, question, default, choices=None):
        """Asks one short question. Without a terminal, or with --yes, returns the recommended default. choices: list of allowed strings."""
        if self.yes or not self.tty:
            return default
        suffix = " [%s]" % default if default else ""
        while True:
            try:
                ans = input("  " + self._c("1", "?") + " " + question + suffix + " ").strip()
            except EOFError:
                print(default); return default
            if not sys.stdin.isatty(): print(ans or default)   # scripted run: echo the answer so logs read like a session
            ans = ans or default
            if choices is None or ans in choices:
                return ans
            print("    choose one of: " + ", ".join(choices))

    def confirm(self, question, default=True):
        d = "Y/n" if default else "y/N"
        a = self.ask(question + " (" + d + ")", "y" if default else "n")
        return a.lower().startswith("y")
