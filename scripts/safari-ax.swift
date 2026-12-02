// Safari 27+ 的无障碍树观测与受限按钮点击。只在 macOS 运行；由 scripts/npm-browser.mjs 按源码哈希编译缓存。
//   snapshot                         只读，输出 JSON
//   press-web-button <按钮名> <id>   仅 "Sign In" / "Use security key"
//   press-passkey-continue <id>      仅 npmjs.com 的 Passkey 确认弹窗里的「继续 / Continue」
// <id> 是本次 CLI 授权的标识：点击时焦点窗口活动网页的 AXURL 必须属于它（路径 /auth/cli/<id>、/login/cli/<id> 或 next=/login/cli/<id>）。
// 点击一律走 AXPress，不合成鼠标事件；绝不读取任何输入框的值（密码框只报告存在与归属）。
import AppKit
import ApplicationServices
import Foundation

enum K {
    static let safari = "com.apple.Safari"
    static let helper = "com.apple.AuthenticationServices.Helper"
    static let webButtons = ["Sign In", "Use security key"]
    static let continueTitles = ["继续", "Continue"]
    static let choiceRoles: Set<String> = ["AXRadioButton", "AXRow", "AXCell", "AXPopUpButton", "AXMenuButton", "AXComboBox"]
    static let maxNodes = 20000
    static let maxDepth = 60
}

func attr(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}

func text(_ e: AXUIElement, _ name: String) -> String? {
    guard let s = attr(e, name) as? String else { return nil }
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty ? nil : t
}

// 扫描没读全的原因；只记第一条。
final class Gaps {
    var reason: String?
    func note(_ r: String) { if reason == nil { reason = r } }
}

// 没有该属性（noValue / attributeUnsupported）是正常的；其他读取错误或超时算扫描不完整。
func read(_ e: AXUIElement, _ name: String, _ gaps: Gaps) -> CFTypeRef? {
    var v: CFTypeRef?
    let r = AXUIElementCopyAttributeValue(e, name as CFString, &v)
    if r == .success { return v }
    if r != .noValue && r != .attributeUnsupported { gaps.note("读取 \(name) 出错（\(r.rawValue)）") }
    return nil
}

func children(_ e: AXUIElement, _ gaps: Gaps) -> [AXUIElement] { read(e, "AXChildren", gaps) as? [AXUIElement] ?? [] }

func role(_ e: AXUIElement, _ gaps: Gaps) -> String { read(e, "AXRole", gaps) as? String ?? "" }

func withinLimits(_ depth: Int, _ nodes: Int, _ gaps: Gaps) -> Bool {
    if depth >= K.maxDepth { gaps.note("达到深度上限"); return false }
    if nodes >= K.maxNodes { gaps.note("达到节点数上限"); return false }
    return true
}

func urlString(_ e: AXUIElement) -> String? {
    guard let v = attr(e, "AXURL") else { return nil }
    if CFGetTypeID(v) == CFURLGetTypeID() { return CFURLGetString((v as! CFURL)) as String }
    return v as? String
}

func rect(_ e: AXUIElement) -> Any {
    guard let p = attr(e, "AXPosition"), let s = attr(e, "AXSize") else { return NSNull() }
    var pt = CGPoint.zero, sz = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &pt), AXValueGetValue(s as! AXValue, .cgSize, &sz) else { return NSNull() }
    return ["x": pt.x, "y": pt.y, "width": sz.width, "height": sz.height]
}

func json(_ s: String?) -> Any { s.map { $0 as Any } ?? NSNull() }

func emit(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
}

func isSecure(_ role: String, _ subrole: String?) -> Bool { role == "AXSecureTextField" || subrole == "AXSecureTextField" }

func bundleId(of e: AXUIElement) -> String? {
    var pid: pid_t = 0
    guard AXUIElementGetPid(e, &pid) == .success else { return nil }
    return NSRunningApplication(processIdentifier: pid)?.bundleIdentifier
}

// 窗口与 Sheet 的结构判断只依赖这五个操作：真机用 AXUIElement，逻辑验证用模拟节点。
struct Tree<E> {
    let role: (E) -> String?
    let parent: (E) -> E?
    let children: (E) -> [E]
    let sheets: (E) -> [E]
    let same: (E, E) -> Bool
}

let ax = Tree<AXUIElement>(role: { text($0, "AXRole") }, parent: { attr($0, "AXParent").map { $0 as! AXUIElement } },
                           children: { attr($0, "AXChildren") as? [AXUIElement] ?? [] },
                           sheets: { attr($0, "AXSheets") as? [AXUIElement] ?? [] }, same: { CFEqual($0, $1) })

// 沿 AXParent 向上的祖先链（由近及远），带步数上限并在成环时停止。
func ancestors<E>(_ e: E, _ t: Tree<E>) -> [E] {
    var chain: [E] = [], cur = e
    while chain.count < K.maxDepth, let p = t.parent(cur), !t.same(p, e), !chain.contains(where: { t.same($0, p) }) {
        chain.append(p)
        cur = p
    }
    return chain
}

func hasParentChain(_ e: AXUIElement, to target: AXUIElement) -> Bool { ancestors(e, ax).contains { CFEqual($0, target) } }

// target 是否就是 root 或在它的子树里：按 AXChildren 向下，限深度与节点数。
func subtree<E>(_ root: E, contains target: E, _ t: Tree<E>) -> Bool {
    var level = [root], nodes = 0
    for _ in 0..<K.maxDepth where !level.isEmpty {
        if level.contains(where: { t.same($0, target) }) { return true }
        nodes += level.count
        if nodes >= 2000 { return false }
        level = level.flatMap(t.children)
    }
    return false
}

// 焦点可能是附属 Sheet（如通行密钥弹窗）而不是窗口：沿父链找最近的 AXWindow；父链连不到时，
// 只认 AXSheets 里的某个 Sheet 就是它或子树含它的窗口，不拿无关窗口顶替。没有焦点窗口时用主窗口。
func hostWindow<E>(focused: E?, main: E?, windows: [E], _ t: Tree<E>) -> E? {
    guard let focused else { return main }
    if t.role(focused) == "AXWindow" { return focused }
    if let w = ancestors(focused, t).first(where: { t.role($0) == "AXWindow" }) { return w }
    return ([main].compactMap { $0 } + windows).first { w in t.role(w) == "AXWindow" && t.sheets(w).contains { subtree($0, contains: focused, t) } }
}

// 焦点本身是 Sheet 且还没收录时补进顶层 Sheet；它若是已收录 Sheet 里嵌套的子 Sheet，不另算一个。
func withFocusedSheet<E>(_ sheets: [E], focused: E?, _ t: Tree<E>) -> [E] {
    guard let focused, t.role(focused) == "AXSheet" else { return sheets }
    let up = ancestors(focused, t)
    return sheets.contains { s in up.contains { t.same($0, s) } || subtree(s, contains: focused, t) } ? sheets : sheets + [focused]
}

// Sheet 挂在该窗口上：父链连回窗口，或窗口的 AXSheets 列出了它。
func attached<E>(_ sheet: E, to window: E, _ t: Tree<E>) -> Bool {
    ancestors(sheet, t).contains { t.same($0, window) } || t.sheets(window).contains { t.same($0, sheet) }
}

func buttonName(_ e: AXUIElement) -> String { text(e, "AXTitle") ?? text(e, "AXDescription") ?? "" }

final class Page {
    var url: String?
    var title: String?
    var found = false
    var areas: [[String: Any]] = []
    var checkboxes: [[String: Any]] = []
    var fields: [[String: Any]] = []
    var buttons: [(title: String?, description: String?, element: AXUIElement)] = []
    var sheets: [AXUIElement] = []
    var nodes = 0
    let gaps = Gaps()

    func walk(_ e: AXUIElement, _ depth: Int, _ web: Int) {
        guard withinLimits(depth, nodes, gaps) else { return }
        nodes += 1
        let role = role(e, gaps)
        var inner = web
        switch role {
        case "AXSheet" where web == 0:
            if !sheets.contains(where: { CFEqual($0, e) }) { sheets.append(e) }
            return
        case "AXWebArea":
            if web == 0 {
                if found { return }
                found = true
                url = urlString(e)
                title = text(e, "AXTitle")
            } else {
                areas.append(["description": json(text(e, "AXDescription")), "title": json(text(e, "AXTitle")), "rect": rect(e)])
            }
            inner += 1
        case "AXCheckBox" where web > 0:
            checkboxes.append(["title": json(text(e, "AXTitle")), "description": json(text(e, "AXDescription"))])
        case "AXTextField" where web > 0, "AXSecureTextField" where web > 0:
            let subrole = text(e, "AXSubrole")
            fields.append(["role": role, "subrole": json(subrole), "id": json(text(e, "AXDOMIdentifier")),
                           "placeholder": json(text(e, "AXPlaceholderValue")),
                           "label": json(text(e, "AXTitle") ?? text(e, "AXDescription")),
                           "enabled": (attr(e, "AXEnabled") as? Bool) ?? false])
        case "AXButton" where web > 0:
            buttons.append((text(e, "AXTitle"), text(e, "AXDescription"), e))
        default: break
        }
        for c in children(e, gaps) { walk(c, depth + 1, inner) }
    }
}

struct SheetScan {
    var count = 0
    var texts: [String] = []
    var buttons: [String] = []
    var buttonElements: [(name: String, element: AXUIElement)] = []
    var secure: [[String: Any]] = []
    var choiceControls = 0
    var attachedToWindow = false
}

func scanSheets(_ sheets: [AXUIElement], window: AXUIElement, gaps: Gaps) -> SheetScan {
    var scan = SheetScan(count: sheets.count)
    scan.attachedToWindow = sheets.allSatisfy { attached($0, to: window, ax) }
    var nodes = 0
    func walk(_ e: AXUIElement, _ depth: Int) {
        guard withinLimits(depth, nodes, gaps) else { return }
        nodes += 1
        let role = role(e, gaps)
        if role == "AXWebArea" { return }
        if role == "AXStaticText" { if let t = text(e, "AXValue") { scan.texts.append(t) } }
        else if role == "AXButton" {
            let name = buttonName(e)
            scan.buttons.append(name)
            scan.buttonElements.append((name, e))
        } else if isSecure(role, text(e, "AXSubrole")) {
            let owner = bundleId(of: e)
            scan.secure.append(["bundleId": json(owner), "helperOwned": owner == K.helper,
                                "linkedToSafariWindow": hasParentChain(e, to: window),
                                "enabled": (attr(e, "AXEnabled") as? Bool) ?? false])
        } else if K.choiceRoles.contains(role) { scan.choiceControls += 1 }
        for c in children(e, gaps) { walk(c, depth + 1) }
    }
    for s in sheets {
        for name in ["AXTitle", "AXDescription"] { if let t = text(s, name) { scan.texts.append(t) } }
        for c in children(s, gaps) { walk(c, 0) }
    }
    return scan
}

struct Observation {
    var trusted = false
    var front: String?
    var safariRunning = false
    var windowTitle: String?
    var page = Page()
    var sheet: SheetScan?
    var helperPids: [Int] = []

    func report() -> [String: Any] {
        let web: [String: Any] = ["embeddedAreas": page.areas, "checkboxes": page.checkboxes, "textFields": page.fields,
                                  "buttons": page.buttons.map { ["title": json($0.title), "description": json($0.description)] }]
        var sheetValue: Any = NSNull()
        if let s = sheet {
            sheetValue = ["sheets": s.count, "texts": s.texts, "buttons": s.buttons,
                          "secureFields": s.secure, "choiceControls": s.choiceControls, "attachedToWindow": s.attachedToWindow]
        }
        return ["axTrusted": trusted, "frontBundle": json(front), "safariRunning": safariRunning,
                "windowTitle": json(windowTitle), "url": json(page.url), "webTitle": json(page.title),
                "web": web, "sheet": sheetValue, "helperPids": helperPids,
                "incomplete": page.gaps.reason != nil, "incompleteReason": json(page.gaps.reason)]
    }
}

func observe() -> Observation {
    var o = Observation()
    o.trusted = AXIsProcessTrusted()
    o.front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
    o.helperPids = NSRunningApplication.runningApplications(withBundleIdentifier: K.helper).map { Int($0.processIdentifier) }
    guard let safari = NSRunningApplication.runningApplications(withBundleIdentifier: K.safari).first else { return o }
    o.safariRunning = true
    guard o.trusted else { return o }
    let app = AXUIElementCreateApplication(safari.processIdentifier)
    AXUIElementSetMessagingTimeout(app, 3)
    let focused = attr(app, "AXFocusedWindow").map { $0 as! AXUIElement }
    let main = attr(app, "AXMainWindow").map { $0 as! AXUIElement }
    guard let window = hostWindow(focused: focused, main: main, windows: attr(app, "AXWindows") as? [AXUIElement] ?? [], ax) else {
        if focused != nil { o.page.gaps.note("焦点元素找不到宿主 AXWindow") }
        return o
    }
    o.windowTitle = text(window, "AXTitle")
    o.page.walk(window, 0, 0)
    for s in (read(window, "AXSheets", o.page.gaps) as? [AXUIElement]) ?? [] where !o.page.sheets.contains(where: { CFEqual($0, s) }) {
        o.page.sheets.append(s)
    }
    o.page.sheets = withFocusedSheet(o.page.sheets, focused: focused, ax)
    if !o.page.sheets.isEmpty { o.sheet = scanSheets(o.page.sheets, window: window, gaps: o.page.gaps) }
    return o
}

func isNpmURL(_ raw: String?) -> Bool {
    guard let raw, let c = URLComponents(string: raw) else { return false }
    return c.scheme == "https" && c.host == "www.npmjs.com" && c.user == nil && c.password == nil && c.port == nil
}

let cliPath = try! NSRegularExpression(pattern: #"^/(?:login|auth)/cli/([A-Za-z0-9-]+)/?$"#)

func cliPathId(_ path: String) -> String? {
    let ns = path as NSString
    guard let m = cliPath.firstMatch(in: path, range: NSRange(location: 0, length: ns.length)) else { return nil }
    return ns.substring(with: m.range(at: 1))
}

// 与 npm-browser.mjs 的 cliAuthId 一致：路径优先，其次是 next 参数解码后的路径。
func cliAuthId(_ raw: String?) -> String? {
    guard isNpmURL(raw), let c = URLComponents(string: raw!) else { return nil }
    if let id = cliPathId(c.percentEncodedPath) { return id }
    return c.queryItems?.first(where: { $0.name == "next" })?.value.flatMap(cliPathId)
}

// 去掉双向隔离/嵌入符后：登录目标站点必须恰好是 npmjs.com，且去掉邮箱凭据（如 user@gmail.com）后文本里不能出现其他带点的域名。
// 与 npm-browser.mjs 的同名函数一致。
func mentionsOnlyNpmjs(_ texts: [String]) -> Bool {
    var s = texts.joined(separator: " ")
    for u in ["\u{2066}", "\u{2067}", "\u{2068}", "\u{2069}", "\u{202A}", "\u{202B}", "\u{202C}", "\u{202D}", "\u{202E}", "\u{200E}", "\u{200F}", "\u{061C}"] {
        s = s.replacingOccurrences(of: u, with: "")
    }
    let ns = s as NSString
    let email = try! NSRegularExpression(pattern: #"[^@\s“”"']+@[A-Za-z0-9.-]+"#)
    let rest = email.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: ns.length), withTemplate: " ") as NSString
    let re = try! NSRegularExpression(pattern: #"[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*"#)
    let dotted = re.matches(in: rest as String, range: NSRange(location: 0, length: rest.length))
        .map { rest.substring(with: $0.range).lowercased() }.filter { $0.contains(".") }
    // 有引号取引号内全文；无引号取完整的非空白词，只去末尾的 ? . !，不在 @ 或 / 处截断。
    let targets = [#"登录[“"']([^”"']*)[”"']"#, #"(?i)Sign in to (?:[“"']([^”"']*)[”"']|([^\s“”"']+))"#].flatMap { pattern in
        try! NSRegularExpression(pattern: pattern).matches(in: s, range: NSRange(location: 0, length: ns.length)).compactMap { m -> String? in
            guard let i = (1..<m.numberOfRanges).first(where: { m.range(at: $0).location != NSNotFound }) else { return nil }
            var t = ns.substring(with: m.range(at: i)).trimmingCharacters(in: .whitespaces)
            if i == 2 { while let last = t.last, "?.!".contains(last) { t.removeLast() } }
            return t.lowercased()
        }
    }
    return !targets.isEmpty && targets.allSatisfy { $0 == "npmjs.com" } && dotted.allSatisfy { $0 == "npmjs.com" }
}

func fail(_ reason: String) -> Never {
    emit(["ok": false, "reason": reason])
    exit(1)
}

func press(_ element: AXUIElement, _ label: String) -> Never {
    let result = AXUIElementPerformAction(element, kAXPressAction as CFString)
    guard result == .success else { fail("AXPress 失败（\(result.rawValue)）") }
    emit(["ok": true, "pressed": label])
    exit(0)
}

func requireSafariFront(_ o: Observation, _ expected: String) {
    if !o.trusted { fail("没有辅助功能权限") }
    if let reason = o.page.gaps.reason { fail("无障碍树扫描不完整：\(reason)") }
    if o.front != K.safari { fail("前台应用不是 Safari") }
    if !isNpmURL(o.page.url) { fail("活动网页不是 https://www.npmjs.com") }
    if cliAuthId(o.page.url) != expected { fail("活动网页不属于本次 CLI 授权") }
}

func pressWebButton(_ name: String, _ expected: String) -> Never {
    let o = observe()
    requireSafariFront(o, expected)
    let matches = o.page.buttons.filter { $0.title == name || $0.description == name }
    guard matches.count == 1 else { fail("网页内匹配的 \(name) 按钮有 \(matches.count) 个，需要恰好 1 个") }
    press(matches[0].element, name)
}

func pressPasskeyContinue(_ expected: String) -> Never {
    let o = observe()
    requireSafariFront(o, expected)
    if o.helperPids.isEmpty { fail("AuthenticationServices.Helper 没有运行") }
    guard let sheet = o.sheet, sheet.count == 1 else { fail("焦点窗口没有唯一的附属 Sheet") }
    if !sheet.attachedToWindow { fail("Sheet 的父链没有连回已核实的 Safari 窗口") }
    if !sheet.secure.isEmpty { fail("Sheet 已出现密码框") }
    if sheet.choiceControls > 0 { fail("Sheet 含多凭据选择控件") }
    if !mentionsOnlyNpmjs(sheet.texts) { fail("Sheet 文本没有精确指向 npmjs.com") }
    let matches = sheet.buttonElements.filter { K.continueTitles.contains($0.name) }
    guard matches.count == 1 else { fail("Sheet 内「继续/Continue」按钮有 \(matches.count) 个，需要恰好 1 个") }
    press(matches[0].element, matches[0].name)
}

// —— 命令行入口（逻辑验证编译时从这里截断，换成测试入口）——
let args = Array(CommandLine.arguments.dropFirst())
func isId(_ s: String) -> Bool { cliPathId("/auth/cli/\(s)") == s }
switch (args.first, args.count) {
case ("snapshot", 1):
    emit(observe().report())
case ("press-web-button", 3) where K.webButtons.contains(args[1]) && isId(args[2]):
    pressWebButton(args[1], args[2])
case ("press-passkey-continue", 2) where isId(args[1]):
    pressPasskeyContinue(args[1])
default:
    FileHandle.standardError.write(Data("用法：snapshot | press-web-button <Sign In|Use security key> <id> | press-passkey-continue <id>\n".utf8))
    exit(2)
}
