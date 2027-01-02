// The hands and eyes of computer.mjs on Windows: one JSON request a line on
// stdin, one answer a line on stdout, the same as computer_mac.js. The
// PowerShell every Windows brings compiles it (computer.mjs), with a compiler
// that knows C# 5 and nothing newer.
//
// Places are real pixels of the whole desktop. Screens to the left of the main
// one or above it have negative ones.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Automation.Text;

public static class ConsensHands {
  const int MostParts = 900, MostSeen = 6000, ReadsFor = 6000;

  sealed class Failed : Exception {
    public readonly string Code, Detail;
    public Failed(string code, string detail) : base(code) { Code = code; Detail = detail ?? ""; }
  }
  static Failed Fail(string code, string detail = "") { return new Failed(code, detail); }

  // --- Windows' own functions -------------------------------------------------------------------

  [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct Either { [FieldOffset(0)] public MouseInput mouse; [FieldOffset(0)] public KeyInput key; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Either either; }
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint cbSize, dwTime; }
  delegate bool Each(IntPtr window, IntPtr more);

  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int most);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int most);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint one, uint other, bool attach);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr target, uint flags);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern short VkKeyScanEx(char sign, IntPtr layout);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyEx(uint code, uint how, IntPtr layout);
  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr window, bool alt);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr thing, int index, StringBuilder text, int size, out int needed);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int what, out int value, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowBounds(IntPtr window, int what, out Rect value, int size);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint process);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int what, out int value, int size, out int needed);

  // --- What comes in and goes out --------------------------------------------------------------

  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 100 };
  sealed class Request {
    readonly Dictionary<string, object> all;
    public Request(Dictionary<string, object> all) { this.all = all; }
    public bool Has(string name) { object value; return all.TryGetValue(name, out value) && value != null; }
    public string Text(string name) { object value; return all.TryGetValue(name, out value) && value != null ? Convert.ToString(value) : ""; }
    public double Number(string name, double usual = 0) { return Has(name) ? Convert.ToDouble(all[name]) : usual; }
    public bool Yes(string name) { return Has(name) && Convert.ToBoolean(all[name]); }
    public List<string> List(string name) { return Has(name) ? ((IEnumerable)all[name]).Cast<object>().Select(Convert.ToString).ToList() : new List<string>(); }
  }
  static Dictionary<string, object> Said(params object[] pairs) {
    var said = new Dictionary<string, object>();
    for (int i = 0; i < pairs.Length; i += 2) said[(string)pairs[i]] = pairs[i + 1];
    return said;
  }

  // --- Windows on the screen --------------------------------------------------------------------

  sealed class Window {
    public IntPtr Handle; public uint Process; public string Title = "", Class = "", App = ""; public int X, Y, W, H; public bool Small, Tool; public IntPtr Owner;
    public bool Holds(Point at) { return at.X >= X && at.X < X + W && at.Y >= Y && at.Y < Y + H; }
    public Dictionary<string, object> Told() { return Said("id", Handle.ToInt64(), "pid", Process, "app", App, "title", Title, "x", X, "y", Y, "w", W, "h", H, "small", Small, "front", Handle == Front()); }
  }
  static readonly Dictionary<uint, string> Apps = new Dictionary<uint, string>();
  static readonly Dictionary<uint, string> Programs = new Dictionary<uint, string>();
  static string ProgramOf(uint process) {
    string name;
    if (Programs.TryGetValue(process, out name)) return name;
    try { name = Process.GetProcessById((int)process).ProcessName; } catch { name = ""; }
    return Programs[process] = name;
  }
  static string AppOf(uint process) {
    string name;
    if (Apps.TryGetValue(process, out name)) return name;
    name = ProgramOf(process);
    try {
      var about = Process.GetProcessById((int)process).MainModule.FileVersionInfo.FileDescription;
      if (!string.IsNullOrWhiteSpace(about)) name = about.Trim();
    } catch { /* one with more rights does not tell */ }
    return Apps[process] = name;
  }
  static IntPtr Front() {
    var front = GetForegroundWindow();
    return front == IntPtr.Zero ? front : GetAncestor(front, 2);
  }
  static uint ProcessOf(IntPtr window) { uint process; GetWindowThreadProcessId(window, out process); return process; }
  static Window Read(IntPtr handle) {
    var one = new Window { Handle = handle, Process = ProcessOf(handle), Small = IsIconic(handle), Owner = GetWindow(handle, 4) };
    var text = new StringBuilder(1024);
    GetWindowText(handle, text, text.Capacity);
    one.Title = text.ToString();
    text = new StringBuilder(256);
    GetClassName(handle, text, text.Capacity);
    one.Class = text.ToString();
    one.App = one.Class == "ApplicationFrameWindow" && one.Title != "" ? one.Title : AppOf(one.Process);
    one.Tool = (GetWindowLong(handle, -20) & 0x80) != 0;
    Rect rect;
    // The frame one sees. The window itself has a clear border around it.
    if (DwmGetWindowBounds(handle, 9, out rect, 16) != 0 || rect.Right <= rect.Left) GetWindowRect(handle, out rect);
    one.X = rect.Left; one.Y = rect.Top; one.W = rect.Right - rect.Left; one.H = rect.Bottom - rect.Top;
    return one;
  }
  /** In front first. Apps from the Store that rest have windows nobody sees. */
  static List<Window> Layers() {
    var found = new List<Window>();
    EnumWindows((handle, more) => {
      int cloaked;
      if (!IsWindowVisible(handle) || (DwmGetWindowAttribute(handle, 14, out cloaked, 4) == 0 && cloaked != 0)) return true;
      var one = Read(handle);
      if (one.Small || (one.W > 1 && one.H > 1)) found.Add(one);
      return true;
    }, IntPtr.Zero);
    return found;
  }
  static readonly HashSet<string> Shell = new HashSet<string> { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow" };
  static bool Popup(Window one) { return one.Class == "#32768" || one.Class == "ComboLBox" || one.Class.StartsWith("Xaml_WindowedPopup") || one.Class == "tooltips_class32" || (one.Title == "" && one.Owner != IntPtr.Zero); }
  static bool Belongs(Window one, Window target) {
    if (one.Handle == target.Handle) return false;
    for (var owner = one.Owner; owner != IntPtr.Zero; owner = GetWindow(owner, 4)) if (owner == target.Handle) return true;
    return one.Process == target.Process && Popup(one);
  }
  static Window Aim(Request request) {
    var handle = new IntPtr((long)request.Number("window"));
    if (!IsWindow(handle) || !IsWindowVisible(handle)) throw Fail("no_window");
    var target = Read(handle);
    if (Persons(target)) throw Fail("persons", target.App);
    return target;
  }
  /** Questions of Windows and of consens. Only the person answers those. */
  static readonly HashSet<string> Theirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "consens", "consent", "CredentialUIBroker", "LogonUI", "LockApp", "SecurityHealthHost" };
  static readonly string PromptFile = Environment.GetEnvironmentVariable("CONSENS_PROMPT");
  static uint LocalPrompt() {
    if (!File.Exists(PromptFile)) return 0;
    int pid;
    try { if (int.TryParse(File.ReadAllText(PromptFile), out pid)) return pid < 0 ? 0 : (uint)pid; }
    catch (IOException) { }
    return uint.MaxValue;
  }
  static readonly uint DesktopPid = Convert.ToUInt32(Environment.GetEnvironmentVariable("CONSENS_DESKTOP_PID"));
  static bool Persons(Window one) { return DesktopPid == one.Process || LocalPrompt() == one.Process || Theirs.Contains(ProgramOf(one.Process)); }

  static bool? higher;
  static bool Higher(uint process) {
    IntPtr token;
    int value, needed;
    if (!higher.HasValue) {
      higher = false;
      if (OpenProcessToken(Process.GetCurrentProcess().Handle, 8, out token)) {
        higher = GetTokenInformation(token, 20, out value, 4, out needed) && value != 0;
        CloseHandle(token);
      }
    }
    if (higher.Value) return false;
    var handle = OpenProcess(0x1000, false, process);
    if (handle == IntPtr.Zero) return true;
    try {
      if (!OpenProcessToken(handle, 8, out token)) return Marshal.GetLastWin32Error() == 5;
      var raised = GetTokenInformation(token, 20, out value, 4, out needed) && value != 0;
      CloseHandle(token);
      return raised;
    } finally { CloseHandle(handle); }
  }

  static bool InFront(Window target) {
    var front = Front();
    if (front == target.Handle) return true;
    return front != IntPtr.Zero && Belongs(Read(front), target);
  }
  /** Start, search and the like lie over everything and let nothing in front of them until they are closed. */
  static bool Flyout(IntPtr window) {
    uint process;
    if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out process) == 0) return false;
    try { return new[] { "SearchHost", "SearchApp", "StartMenuExperienceHost", "ShellExperienceHost" }.Contains(Process.GetProcessById((int)process).ProcessName); } catch (Exception) { return false; }
  }
  static void Bring(Window target) {
    // Windows lets no program send keys or clicks to one with more rights than its own, and says nothing about it.
    if (Higher(target.Process)) throw Fail("elevated", target.App);
    if (InFront(target)) return;
    if (IsIconic(target.Handle)) ShowWindow(target.Handle, 9);
    for (int tries = 0; tries < 6; tries += 1) {
      // Only the program that got the last input may put a window in front.
      if (tries == 0) Send(Moved(0, 0, 1));
      if (Flyout(GetForegroundWindow())) { Send(Stroke(0x1B, true)); Send(Stroke(0x1B, false)); Thread.Sleep(250); }
      if (tries == 2) { Send(Stroke(0x12, true)); Send(Stroke(0x12, false)); }
      var front = GetForegroundWindow();
      uint process, other = front == IntPtr.Zero ? 0 : GetWindowThreadProcessId(front, out process), self = GetCurrentThreadId();
      var joined = tries > 0 && other != 0 && other != self && AttachThreadInput(self, other, true);
      BringWindowToTop(target.Handle);
      SetForegroundWindow(target.Handle);
      if (joined) AttachThreadInput(self, other, false);
      if (tries == 3) SwitchToThisWindow(target.Handle, true);
      if (tries == 4) try { AutomationElement.FromHandle(target.Handle).SetFocus(); } catch (Exception) { }
      // A window that comes back from the task bar gets the keyboard with it.
      if (tries == 5) { ShowWindow(target.Handle, 6); Thread.Sleep(300); ShowWindow(target.Handle, 9); }
      for (int i = 0; i < 10; i += 1) {
        Thread.Sleep(50);
        if (InFront(target)) return;
      }
    }
    var holds = Front();
    throw Fail("not_front", holds == IntPtr.Zero || holds == target.Handle ? target.App : target.App + " (" + Read(holds).App + " stays there)");
  }

  // --- Elements -----------------------------------------------------------------------------------

  sealed class Part { public AutomationElement Element; public string Name, Site; public bool Secret; }
  static List<Part> kept = new List<Part>();
  static HashSet<string> closed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

  static readonly AutomationProperty[] Wanted = {
    AutomationElement.ControlTypeProperty, AutomationElement.NameProperty, AutomationElement.BoundingRectangleProperty, AutomationElement.IsOffscreenProperty, AutomationElement.IsEnabledProperty,
    AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsPasswordProperty, AutomationElement.HelpTextProperty, AutomationElement.ClassNameProperty,
    ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty, RangeValuePattern.ValueProperty,
  };
  static CacheRequest Asks(TreeScope scope) {
    var request = new CacheRequest { TreeScope = scope, AutomationElementMode = AutomationElementMode.Full, TreeFilter = Automation.ControlViewCondition };
    foreach (var one in Wanted) request.Add(one);
    return request;
  }
  static object Cached(AutomationElement element, AutomationProperty property) {
    try {
      var value = element.GetCachedPropertyValue(property, true);
      return value == AutomationElement.NotSupported ? null : value;
    } catch { return null; }
  }
  static readonly HashSet<string> Quiet = new HashSet<string> { "Pane", "Group", "Custom", "Window", "List", "ListItem", "DataItem", "Tree", "Table", "DataGrid", "Tab", "ToolBar", "MenuBar", "StatusBar", "Image", "Text", "Separator", "TitleBar", "Header", "Document" };
  static readonly HashSet<string> Skipped = new HashSet<string> { "ScrollBar", "Thumb", "Separator" };
  static readonly HashSet<string> Clips = new HashSet<string> { "List", "Tree", "DataGrid", "Document", "Table" };
  static string Cut(string text, int most) {
    if (string.IsNullOrEmpty(text)) return "";
    return text.Length > most ? text.Substring(0, most) : text;
  }
  static string HostOf(string address) {
    Uri uri;
    return Uri.TryCreate(address, UriKind.Absolute, out uri) && uri.Scheme.StartsWith("http") ? uri.Host : "";
  }

  sealed class Reader {
    public readonly List<Dictionary<string, object>> Parts = new List<Dictionary<string, object>>();
    public readonly List<Part> Kept = new List<Part>();
    public bool Cut;
    int seen;
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly CacheRequest asks = Asks(TreeScope.Element | TreeScope.Children);

    public string Walk(AutomationElement element, int depth, System.Windows.Rect within, string site) {
      if (seen >= MostSeen || Parts.Count >= MostParts || clock.ElapsedMilliseconds > ReadsFor) { Cut = true; return ""; }
      seen += 1;
      var type = Cached(element, AutomationElement.ControlTypeProperty) as ControlType;
      var role = type == null ? "Element" : type.ProgrammaticName.Replace("ControlType.", "");
      if (Skipped.Contains(role)) return "";
      var place = Cached(element, AutomationElement.BoundingRectangleProperty);
      var rect = place is System.Windows.Rect ? (System.Windows.Rect)place : System.Windows.Rect.Empty;
      var sized = !rect.IsEmpty && rect.Width > 0 && rect.Height > 0 && !double.IsInfinity(rect.Width);
      var shown = sized ? System.Windows.Rect.Intersect(rect, within) : System.Windows.Rect.Empty;
      var visible = sized && !shown.IsEmpty && shown.Width > 0 && shown.Height > 0;
      if (sized && !visible) return "";
      var name = (Cached(element, AutomationElement.NameProperty) as string ?? "").Trim();
      var secret = true.Equals(Cached(element, AutomationElement.IsPasswordProperty));
      var value = secret ? "" : Cached(element, ValuePattern.ValueProperty) as string ?? "";
      var toggle = Cached(element, TogglePattern.ToggleStateProperty);
      if (toggle is ToggleState) value = (ToggleState)toggle == ToggleState.On ? "on" : (ToggleState)toggle == ToggleState.Off ? "off" : "mixed";
      if (value == "" && !secret) { var range = Cached(element, RangeValuePattern.ValueProperty); if (range is double) value = Convert.ToString(range, System.Globalization.CultureInfo.InvariantCulture); }
      if (value == "" && !secret && visible && (role == "Document" || role == "Edit")) value = Written(element);
      if (role == "Document" && HostOf(value) != "") { site = value; value = ""; }
      if (value == name) value = "";
      var hint = name == "" ? Cached(element, AutomationElement.HelpTextProperty) as string ?? "" : "";
      var keeps = visible && (name != "" || value != "" || hint != "" || !Quiet.Contains(role));
      var index = Parts.Count;
      if (keeps) {
        var expanded = Cached(element, ExpandCollapsePattern.ExpandCollapseStateProperty);
        Parts.Add(Said("role", role, "name", ConsensHands.Cut(name, 400), "value", ConsensHands.Cut(value, 2000), "hint", ConsensHands.Cut(hint, 200), "depth", depth,
          "x", shown.X, "y", shown.Y, "w", shown.Width, "h", shown.Height, "off", false.Equals(Cached(element, AutomationElement.IsEnabledProperty)), "on", true.Equals(Cached(element, AutomationElement.HasKeyboardFocusProperty)),
          "picked", true.Equals(Cached(element, SelectionItemPattern.IsSelectedProperty)), "open", expanded is ExpandCollapseState && (ExpandCollapseState)expanded == ExpandCollapseState.Expanded, "secret", secret, "site", site));
        Kept.Add(new Part { Element = element, Name = name, Site = site, Secret = secret });
      }
      var inside = "";
      try {
        var whole = element.GetUpdatedCache(asks);
        var area = visible && Clips.Contains(role) ? shown : within;
        foreach (AutomationElement child in whole.CachedChildren) {
          var told = Walk(child, depth + (keeps ? 1 : 0), area, site);
          if (inside.Length < 160 && told != "") inside += (inside == "" ? "" : " ") + told;
        }
      } catch (ElementNotAvailableException) { /* gone while it was read */
      } catch (InvalidOperationException) { /* the same, or a program that does not answer for this one */
      } catch (COMException) { }
      if (keeps && name == "" && role != "Edit" && role != "Document") Parts[index]["name"] = ConsensHands.Cut(inside, 160);
      return name != "" ? name : value != "" ? ConsensHands.Cut(value, 160) : inside;
    }
    static string Written(AutomationElement element) {
      try {
        object pattern;
        return element.TryGetCurrentPattern(TextPattern.Pattern, out pattern) ? ((TextPattern)pattern).DocumentRange.GetText(2000) : "";
      } catch { return ""; }
    }
  }

  static Part PartOf(Request request, string name = "part") {
    var index = (int)request.Number(name);
    if (index < 0 || index >= kept.Count) throw Fail("no_part");
    return kept[index];
  }
  static void Mine(Part part) { if (part.Site != "" && closed.Contains(HostOf(part.Site))) throw Fail("persons", "consens"); }
  static System.Windows.Rect Place(Part part) {
    try {
      var rect = part.Element.Current.BoundingRectangle;
      if (rect.IsEmpty || rect.Width <= 0 || rect.Height <= 0) throw Fail("part_hidden", part.Name);
      return rect;
    } catch (ElementNotAvailableException) { throw Fail("part_gone", part.Name); }
  }
  static Point Middle(System.Windows.Rect rect) { return new Point { X = (int)Math.Floor(rect.X + rect.Width / 2), Y = (int)Math.Floor(rect.Y + rect.Height / 2) }; }
  static Part SiteAt(Point at) {
    for (int i = kept.Count - 1; i >= 0; i -= 1) {
      if (kept[i].Site == "") continue;
      try { if (kept[i].Element.Current.BoundingRectangle.Contains(at.X, at.Y)) return kept[i]; } catch { /* no longer there */ }
    }
    return null;
  }
  static Point Spot(Request request, string part, string x, string y, Window target) {
    if (!request.Has(part)) {
      var at = new Point { X = (int)Math.Round(request.Number(x)), Y = (int)Math.Round(request.Number(y)) };
      var under = SiteAt(at);
      if (under != null) Mine(under);
      return at;
    }
    var one = PartOf(request, part);
    Mine(one);
    var place = Middle(Place(one));
    if (target == null || target.Holds(place) || Layers().Any(each => Belongs(each, target) && each.Holds(place))) return place;
    IntoView(one);
    return Middle(Place(one));
  }
  static bool IntoView(Part part) {
    try {
      object pattern;
      if (!part.Element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) return false;
      ((ScrollItemPattern)pattern).ScrollIntoView();
      Thread.Sleep(250);
      return true;
    } catch (ElementNotAvailableException) { throw Fail("part_gone", part.Name);
    } catch (InvalidOperationException) { return false; }
  }
  /** What a press at a place would hit has to be the window that is meant, or one of its own. */
  static void Clear(Point place, Window target) {
    var hit = WindowFromPoint(place);
    // Start takes a moment to go, also after the window has come to the front.
    for (int i = 0; i < 12 && hit != IntPtr.Zero && Flyout(GetAncestor(hit, 2)) && !Flyout(target.Handle); i += 1) {
      if (i == 4 && Flyout(GetForegroundWindow())) { Send(Stroke(0x1B, true)); Send(Stroke(0x1B, false)); }
      Thread.Sleep(150);
      hit = WindowFromPoint(place);
    }
    if (!InFront(target)) Bring(target);
    if (hit == IntPtr.Zero) throw Fail("covered");
    var root = Read(GetAncestor(hit, 2));
    if (Persons(root)) throw Fail("persons", root.App);
    if (root.Handle != target.Handle && !Belongs(root, target)) throw Fail("covered", root.App);
  }
  static AutomationElement Focused() { try { return AutomationElement.FocusedElement; } catch { return null; } }
  static void NoSecret() {
    var field = Focused();
    try { if (field != null && field.Current.IsPassword) throw Fail("secret"); } catch (ElementNotAvailableException) { }
  }
  static void MayType() {
    var field = Focused();
    if (field == null) return;
    System.Windows.Rect rect;
    try {
      if (field.Current.IsPassword) throw Fail("secret");
      rect = field.Current.BoundingRectangle;
    } catch (ElementNotAvailableException) { return; }
    var under = rect.IsEmpty ? null : SiteAt(Middle(rect));
    if (under != null) Mine(under);
  }

  // --- Mouse and keyboard --------------------------------------------------------------------------

  static uint own;
  static uint persons;
  static uint Tick() { return unchecked((uint)Environment.TickCount); }
  static uint LastTick() { var info = new LastInput { cbSize = 8 }; return GetLastInputInfo(ref info) ? info.dwTime : 0; }
  /** Windows counts what this program sends as input of the person. */
  static void Notice() {
    var last = LastTick();
    if (own == 0 || unchecked((int)(last - own)) > 32) persons = last;
  }
  static void Send(params Input[] inputs) {
    if (LocalPrompt() != 0 && inputs.Any(i => i.type == 1 ? (i.either.key.dwFlags & 2) == 0 :
        (i.either.mouse.dwFlags & (4 | 16 | 64)) == 0)) throw Fail("persons", "consens");
    Notice();
    var sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Input)));
    own = Tick();
    if (sent != inputs.Length) throw Fail("no_input");
  }
  static Input Moved(int dx, int dy, uint flags, uint data = 0) { return new Input { type = 0, either = new Either { mouse = new MouseInput { dx = dx, dy = dy, dwFlags = flags, mouseData = data } } }; }
  static readonly HashSet<ushort> Extended = new HashSet<ushort> { 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D };
  static IntPtr Layout() { uint process; return GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), out process)); }
  static Input Stroke(ushort code, bool down) {
    return new Input { type = 1, either = new Either { key = new KeyInput { wVk = code, wScan = (ushort)MapVirtualKeyEx(code, 0, Layout()), dwFlags = (Extended.Contains(code) ? 1u : 0u) | (down ? 0u : 2u) } } };
  }
  static void GoTo(Point to) {
    int left = GetSystemMetrics(76), top = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
    Send(Moved((int)(((long)(to.X - left) * 65536 + 32768) / width), (int)(((long)(to.Y - top) * 65536 + 32768) / height), 0xC001));
    Point now;
    if (GetCursorPos(out now) && (now.X != to.X || now.Y != to.Y)) SetCursorPos(to.X, to.Y);
  }
  static void Glide(Point to, int time = 90) {
    Point from;
    GetCursorPos(out from);
    int steps = Math.Max(2, time / 15);
    for (int i = 1; i <= steps; i += 1) {
      GoTo(new Point { X = from.X + (to.X - from.X) * i / steps, Y = from.Y + (to.Y - from.Y) * i / steps });
      Thread.Sleep(Math.Max(1, time / steps));
    }
  }
  static uint held;
  /** The buttons of a mouse for the left hand are exchanged on the way. */
  static uint Down(string button) {
    if (button == "middle") return 0x20;
    var left = button != "right";
    return left != (GetSystemMetrics(23) != 0) ? 2u : 8u;
  }
  static void Press(uint down) { Send(Moved(0, 0, down)); held = down; }
  static void Release() { if (held == 0) return; var up = held * 2; held = 0; Send(Moved(0, 0, up)); }

  static readonly Dictionary<string, ushort> Mods = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
    { "control", 0x11 }, { "ctrl", 0x11 }, { "strg", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "option", 0x12 }, { "win", 0x5B }, { "windows", 0x5B }, { "meta", 0x5B }, { "super", 0x5B }, { "command", 0x5B }, { "cmd", 0x5B },
  };
  static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
    { "enter", 0x0D }, { "return", 0x0D }, { "tab", 0x09 }, { "space", 0x20 }, { "backspace", 0x08 }, { "delete", 0x2E }, { "del", 0x2E }, { "insert", 0x2D }, { "escape", 0x1B }, { "esc", 0x1B },
    { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "arrowleft", 0x25 }, { "arrowup", 0x26 }, { "arrowright", 0x27 }, { "arrowdown", 0x28 },
    { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 }, { "capslock", 0x14 }, { "printscreen", 0x2C }, { "contextmenu", 0x5D }, { "menu", 0x5D },
  };
  static List<ushort> Chord(string said) {
    var parts = (said == "+" ? "plus" : said.EndsWith("++") ? said.Substring(0, said.Length - 1) + "plus" : said).Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries).Select(one => one.Trim()).ToList();
    var codes = new List<ushort>();
    ushort code;
    if (parts.Count == 0) return null;
    foreach (var one in parts.Take(parts.Count - 1)) {
      if (!Mods.TryGetValue(one, out code)) return null;
      codes.Add(code);
    }
    var last = parts[parts.Count - 1] == "plus" ? "+" : parts[parts.Count - 1];
    int number;
    if (Mods.TryGetValue(last, out code) || Keys.TryGetValue(last, out code)) codes.Add(code);
    else if (last.Length > 1 && char.ToLowerInvariant(last[0]) == 'f' && int.TryParse(last.Substring(1), out number) && number >= 1 && number <= 24) codes.Add((ushort)(0x6F + number));
    else if (last.Length == 1) {
      var sign = codes.Count > 0 ? char.ToLowerInvariant(last[0]) : last[0];
      var found = VkKeyScanEx(sign, Layout());
      if (found == -1) return null;
      foreach (var pair in new[] { new[] { 1, 0x10 }, new[] { 2, 0x11 }, new[] { 4, 0x12 } }) if (((found >> 8) & pair[0]) != 0 && !codes.Contains((ushort)pair[1])) codes.Add((ushort)pair[1]);
      codes.Add((ushort)(found & 0xFF));
    } else return null;
    return codes;
  }
  static void Strike(List<ushort> codes, int time) {
    var down = new List<ushort>();
    try {
      foreach (var code in codes) { Send(Stroke(code, true)); down.Add(code); }
      Thread.Sleep(Math.Max(25, time));
    } finally {
      down.Reverse();
      foreach (var code in down) Send(Stroke(code, false));
    }
  }
  static void Write(string text, Action<int> sure) {
    text = text.Replace("\r\n", "\n").Replace('\r', '\n');
    for (int i = 0; i < text.Length; i += 1) {
      var tabbed = i > 0 && text[i - 1] == '\t';
      // The next field can be one for a password, and a program needs a moment to go there.
      if (tabbed) Thread.Sleep(80);
      if (tabbed || i % 16 == 0) sure(i);
      if (text[i] == '\n' || text[i] == '\t') { Strike(new List<ushort> { (ushort)(text[i] == '\n' ? 0x0D : 0x09) }, 0); continue; }
      var pair = char.IsHighSurrogate(text[i]) && i + 1 < text.Length ? 2 : 1;
      var inputs = new List<Input>();
      for (int half = 0; half < pair; half += 1) {
        foreach (var up in new[] { 0u, 2u }) inputs.Add(new Input { type = 1, either = new Either { key = new KeyInput { wScan = text[i + half], dwFlags = 4u | up } } });
      }
      Send(inputs.ToArray());
      i += pair - 1;
      Thread.Sleep(5);
    }
  }

  // --- Pictures ---------------------------------------------------------------------------------------

  static Dictionary<string, object> Shot(Rectangle area, IntPtr alone, int longest, int sharp) {
    using (var whole = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb)) {
      using (var canvas = Graphics.FromImage(whole)) {
        if (alone == IntPtr.Zero) canvas.CopyFromScreen(area.Location, System.Drawing.Point.Empty, area.Size);
        else {
          Rect rect;
          GetWindowRect(alone, out rect);
          using (var window = new Bitmap(Math.Max(1, rect.Right - rect.Left), Math.Max(1, rect.Bottom - rect.Top), PixelFormat.Format24bppRgb)) {
            using (var inner = Graphics.FromImage(window)) {
              var target = inner.GetHdc();
              try { if (!PrintWindow(alone, target, 2)) throw Fail("no_picture"); } finally { inner.ReleaseHdc(target); }
            }
            canvas.DrawImageUnscaled(window, rect.Left - area.X, rect.Top - area.Y);
          }
        }
      }
      var small = Jpeg(whole, longest, 75);
      var said = Said("w", small.Item2, "h", small.Item3, "data", small.Item1, "x", area.X, "y", area.Y, "across", area.Width, "down", area.Height);
      if (sharp > 0) { var large = Jpeg(whole, sharp, 80); said["sharp"] = Said("w", large.Item2, "h", large.Item3, "data", large.Item1); }
      return said;
    }
  }
  static Tuple<string, int, int> Jpeg(Bitmap whole, int longest, long quality) {
    var part = Math.Min(1.0, (double)longest / Math.Max(whole.Width, whole.Height));
    int w = Math.Max(1, (int)Math.Round(whole.Width * part)), h = Math.Max(1, (int)Math.Round(whole.Height * part));
    using (var small = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (var canvas = Graphics.FromImage(small)) {
        canvas.InterpolationMode = InterpolationMode.HighQualityBicubic;
        canvas.PixelOffsetMode = PixelOffsetMode.HighQuality;
        canvas.DrawImage(whole, 0, 0, w, h);
      }
      using (var file = new MemoryStream())
      using (var how = new EncoderParameters(1)) {
        how.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        small.Save(file, ImageCodecInfo.GetImageEncoders().First(one => one.MimeType == "image/jpeg"), how);
        return Tuple.Create(Convert.ToBase64String(file.ToArray()), w, h);
      }
    }
  }
  static List<Rectangle> Screens() { return System.Windows.Forms.Screen.AllScreens.OrderByDescending(one => one.Primary).Select(one => one.Bounds).ToList(); }

  // --- What it can be asked -------------------------------------------------------------------------

  static Dictionary<string, object> State() {
    var desktop = OpenInputDesktop(0, false, 1);
    var name = new StringBuilder(256);
    int needed;
    var usual = desktop != IntPtr.Zero && GetUserObjectInformation(desktop, 2, name, 512, out needed) && name.ToString() == "Default";
    if (desktop != IntPtr.Zero) CloseDesktop(desktop);
    // Session 0 is that of services, which has no screen.
    return Said("control", true, "screen", true, "locked", !usual, "away", Process.GetCurrentProcess().SessionId == 0);
  }
  static Dictionary<string, object> Windows() {
    var screens = Screens().Select((one, index) => Said("number", index + 1, "x", one.X, "y", one.Y, "w", one.Width, "h", one.Height, "scale", 1)).ToList();
    var windows = Layers().Where(one => !Shell.Contains(one.Class) && !one.Tool && one.Title != "" && (one.Small || (one.W > 40 && one.H > 40))).Take(60).Select(one => one.Told()).ToList();
    return Said("screens", screens, "windows", windows);
  }
  static Dictionary<string, object> Parts(Request request) {
    var target = Aim(request);
    if (target.Small) return Said("parts", new List<object>(), "cut", false, "menus", new List<string>(), "front", false);
    var reader = new Reader();
    var screen = System.Windows.Forms.SystemInformation.VirtualScreen;
    var desk = new System.Windows.Rect(screen.X, screen.Y, screen.Width, screen.Height);
    var asks = Asks(TreeScope.Element);
    foreach (var one in Layers().Where(each => Belongs(each, target) && Popup(each)).Take(6).Concat(new[] { target })) {
      try { reader.Walk(AutomationElement.FromHandle(one.Handle).GetUpdatedCache(asks), 0, desk, ""); } catch (ElementNotAvailableException) { } catch (COMException) { } catch (InvalidOperationException) { }
    }
    kept = reader.Kept;
    return Said("parts", reader.Parts, "cut", reader.Cut, "menus", new List<string>(), "front", InFront(target));
  }
  static Dictionary<string, object> Picture(Request request) {
    int longest = (int)request.Number("longest", 1400), sharp = (int)request.Number("sharp");
    if (request.Has("screen")) {
      var screens = Screens();
      var number = (int)request.Number("screen");
      if (number < 1 || number > screens.Count) throw Fail("no_screen");
      return Shot(screens[number - 1], IntPtr.Zero, longest, sharp);
    }
    var target = Aim(request);
    if (target.Small) throw Fail("small");
    var area = new Rectangle(target.X, target.Y, target.W, target.H);
    if (!InFront(target)) return Shot(area, target.Handle, longest, sharp);
    foreach (var one in Layers().Where(each => Belongs(each, target))) area = Rectangle.Union(area, new Rectangle(one.X, one.Y, one.W, one.H));
    // A maximised window reaches over the edge of its screen.
    area.Intersect(System.Windows.Forms.SystemInformation.VirtualScreen);
    if (area.Width < 1 || area.Height < 1) throw Fail("no_picture");
    return Shot(area, IntPtr.Zero, longest, sharp);
  }
  static void Click(Request request) {
    var target = Aim(request);
    var mods = request.List("held").Select(one => { ushort code; if (!Mods.TryGetValue(one, out code)) throw Fail("no_key", one); return code; }).ToList();
    if (request.Has("part")) {
      var part = PartOf(request);
      Mine(part);
      try { if (!part.Element.Current.IsEnabled) throw Fail("part_off", part.Name); } catch (ElementNotAvailableException) { throw Fail("part_gone", part.Name); }
    }
    Bring(target);
    var place = Spot(request, "part", "x", "y", target);
    Clear(place, target);
    Glide(place);
    Thread.Sleep(40);
    var button = Down(request.Has("button") ? request.Text("button") : "left");
    var count = (int)request.Number("count", 1);
    try {
      foreach (var code in mods) Send(Stroke(code, true));
      for (int i = 0; i < count; i += 1) {
        Press(button);
        Thread.Sleep(Math.Max(35, (int)request.Number("time")));
        Release();
        if (i + 1 < count) Thread.Sleep(70);
      }
    } finally { foreach (var code in Enumerable.Reverse(mods)) Send(Stroke(code, false)); }
  }
  static void Drag(Request request) {
    var target = Aim(request);
    Bring(target);
    Point from = Spot(request, "part", "x", "y", target), to = Spot(request, "to_part", "to_x", "to_y", null);
    Clear(from, target);
    Glide(from);
    Thread.Sleep(60);
    Press(Down("left"));
    Thread.Sleep(140);
    Glide(to, Math.Max(250, (int)request.Number("time", 500)));
    Thread.Sleep(140);
    Release();
  }
  static void Scroll(Request request) {
    var target = Aim(request);
    double dx = request.Number("dx"), dy = request.Number("dy");
    if (request.Has("part") && dx == 0 && dy == 0) {
      var part = PartOf(request);
      if (!IntoView(part)) throw Fail("no_scroll", part.Name);
      return;
    }
    Bring(target);
    var place = request.Has("part") || request.Has("x") ? Spot(request, "part", "x", "y", target) : new Point { X = target.X + target.W / 2, Y = target.Y + target.H / 2 };
    Clear(place, target);
    Glide(place, 40);
    // One notch of a wheel is 120 and moves most pages by about 100 pixels.
    foreach (var way in new[] { new { by = -dy, flag = 0x800u }, new { by = dx, flag = 0x1000u } }) {
      var left = (int)Math.Round(way.by * 1.2);
      while (left != 0) {
        var part = Math.Max(-120, Math.Min(120, left));
        Send(Moved(0, 0, way.flag, unchecked((uint)part)));
        left -= part;
        Thread.Sleep(20);
      }
    }
    Thread.Sleep(200);
  }
  /** Older programs do not know Control+A, and in some it means more than the field. */
  static bool Selected() {
    var field = Focused();
    try {
      object pattern;
      if (field == null || field.Current.ControlType != ControlType.Edit || !field.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return false;
      var text = (TextPattern)pattern;
      var all = text.DocumentRange.GetText(-1);
      if (all == "") return true;
      text.DocumentRange.Select();
      Thread.Sleep(60);
      var chosen = text.GetSelection();
      return chosen.Length == 1 && chosen[0].GetText(-1) == all;
    } catch (Exception) { return false; }
  }
  static void Type(Request request) {
    var target = Aim(request);
    Bring(target);
    MayType();
    if (request.Yes("replaces")) {
      if (!Selected()) Strike(new List<ushort> { 0x11, 0x41 }, 0);
      Thread.Sleep(60);
      Strike(new List<ushort> { 0x08 }, 0);
      Thread.Sleep(60);
    }
    Write(request.Text("text"), done => { if (!InFront(target)) throw Fail("lost_front", Convert.ToString(done)); NoSecret(); });
  }
  static void Key(Request request) {
    var target = Aim(request);
    Bring(target);
    MayType();
    var strokes = request.Text("keys").Split((char[])null, StringSplitOptions.RemoveEmptyEntries).Select(one => { var codes = Chord(one); if (codes == null) throw Fail("no_key", one); return codes; }).ToList();
    if (strokes.Count == 0) throw Fail("no_key");
    for (int i = 0; i < strokes.Count; i += 1) {
      if (i > 0 && !InFront(target)) throw Fail("lost_front", Convert.ToString(i));
      if (i > 0) NoSecret();
      Strike(strokes[i], (int)request.Number("time"));
      Thread.Sleep(60);
    }
  }
  static void Open(Request request) {
    if (request.Has("address")) {
      Process.Start(new ProcessStartInfo(request.Text("address")) { UseShellExecute = true });
      return;
    }
    var wanted = request.Text("app").Trim();
    // Everything the Start menu has, apps from the Store as well.
    dynamic shell = Activator.CreateInstance(System.Type.GetTypeFromProgID("Shell.Application"));
    var names = new List<KeyValuePair<string, string>>();
    foreach (dynamic item in shell.NameSpace("shell:AppsFolder").Items()) names.Add(new KeyValuePair<string, string>((string)item.Name, (string)item.Path));
    var found = names.Where(one => string.Equals(one.Key, wanted, StringComparison.CurrentCultureIgnoreCase)).Concat(names.Where(one => one.Key.IndexOf(wanted, StringComparison.CurrentCultureIgnoreCase) >= 0).OrderBy(one => one.Key.Length)).ToList();
    if (wanted == "" || found.Count == 0) throw Fail("no_app", wanted);
    Process.Start(new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe"), "\"shell:AppsFolder\\" + found[0].Value + "\"") { UseShellExecute = false });
  }

  static Dictionary<string, object> Do(Request request) {
    Point at;
    switch (request.Text("do")) {
      case "state": return State();
      case "begin": closed = new HashSet<string>(request.List("closed"), StringComparer.OrdinalIgnoreCase); return Said();
      case "windows": return Windows();
      case "parts": return Parts(request);
      case "picture": return Picture(request);
      case "pointer":
        Notice();
        GetCursorPos(out at);
        return Said("x", at.X, "y", at.Y, "still", unchecked(Tick() - persons));
      case "bring": Bring(Aim(request)); return Said();
      case "click": Click(request); return Said();
      case "hover": {
        var target = Aim(request);
        Bring(target);
        var place = Spot(request, "part", "x", "y", target);
        Clear(place, target);
        Glide(place, 160);
        return Said();
      }
      case "drag": Drag(request); return Said();
      case "scroll": Scroll(request); return Said();
      case "type": Type(request); return Said();
      case "key": Key(request); return Said();
      case "menu": throw Fail("no_menus");
      case "place": {
        var target = Aim(request);
        if (Higher(target.Process)) throw Fail("elevated", target.App);
        if (IsZoomed(target.Handle) || target.Small) ShowWindow(target.Handle, 9);
        Rect outer;
        GetWindowRect(target.Handle, out outer);
        var now = Read(target.Handle);
        // Without `x` or `w` it stays as it is. What counts is the frame one sees, and the window is larger than that.
        var moves = request.Has("x") && request.Has("y");
        var sizes = request.Number("w") > 0 && request.Number("h") > 0;
        if (!SetWindowPos(target.Handle, IntPtr.Zero, (int)request.Number("x") - (now.X - outer.Left), (int)request.Number("y") - (now.Y - outer.Top),
          (int)request.Number("w") + (outer.Right - outer.Left - now.W), (int)request.Number("h") + (outer.Bottom - outer.Top - now.H), 0x14u | (moves ? 0u : 2u) | (sizes ? 0u : 1u))) throw Fail("no_place");
        Thread.Sleep(250);
        return Said();
      }
      case "open": Open(request); return Said();
      case "up": foreach (var up in new[] { 4u, 16u }) Send(Moved(0, 0, up)); foreach (ushort code in new ushort[] { 0x10, 0x11, 0x12, 0x5B }) Send(Stroke(code, false)); return Said();
      default: throw Fail("unknown");
    }
  }

  static void Loop() {
    // Without it Windows tells this program places of a screen it imagines, and pictures are blurred.
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    output.WriteLine("{\"ready\":true}");
    for (var line = input.ReadLine(); line != null; line = input.ReadLine()) {
      if (line.Trim() == "") continue;
      object id = 0;
      Dictionary<string, object> said;
      try {
        var given = (Dictionary<string, object>)Json.DeserializeObject(line);
        id = given["id"];
        said = Do(new Request(given));
        said["ok"] = true;
      } catch (Exception error) {
        try { Release(); } catch (Failed) { }
        var known = error as Failed;
        said = Said("ok", false, "error", known == null ? "broken" : known.Code, "detail", known == null ? error.GetType().Name + ": " + error.Message : known.Detail);
      }
      said["id"] = id;
      output.WriteLine(Json.Serialize(said));
    }
    try { Release(); } catch (Failed) { }
  }
  public static void Run() {
    // Elements of other programs are to be asked from a thread without windows of its own.
    var thread = new Thread(Loop);
    thread.SetApartmentState(ApartmentState.MTA);
    thread.Start();
    thread.Join();
  }
}
