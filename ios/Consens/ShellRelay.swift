/// Lets the page's handlers reach the shell that owns the page without
/// keeping it alive: the page holds them, and the shell holds the page.
final class ShellRelay {
    weak var shell: Shell?
}
