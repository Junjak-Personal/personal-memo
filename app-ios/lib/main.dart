import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'startup_loading.dart';

/// 웹앱이 사는 곳. 이 껍데기는 «키보드 위 서식 툴바»만 가져가고 나머지는 전부 웹이 한다.
///
/// 왜 이 앱이 있는가: iOS WKWebView 는 interactive-widget=resizes-content 를 지원하지 않아서
/// 키보드가 떠도 레이아웃 뷰포트가 줄지 않는다. 웹으로 툴바를 키보드에 붙이려면 visualViewport 를
/// 쫓아야 하는데, pic-blog 에서 그 방식으로 다섯 번 실패했다. 여기서는 Flutter 가 키보드 위 자리를
/// 잡고, 버튼은 명령만 웹으로 보낸다 — 서식 로직은 웹에만 있다.
const kSite = String.fromEnvironment(
  'SITE',
  defaultValue: 'https://memo.jun-devlog.win',
);

/// 기본값은 운영 주소(설계문서 §13). 개발용은 dev-install.sh 가 맥의 dev 서버 주소를 SITE 로 넘긴다.

/// 껍데기의 색 — 웹(Nuxt UI, neutral)과 같은 값. 시스템 다크·라이트를 따른다.
/// 웹뷰 밖(상태바 영역, 키보드 위 툴바, 연결 실패 화면)이 웹과 다른 색이면 띠처럼 보인다.
class Palette {
  const Palette._({
    required this.ground,
    required this.toolbar,
    required this.line,
    required this.active,
    required this.muted,
  });

  final Color ground;
  final Color toolbar;
  final Color line;
  final Color active;
  final Color muted;

  static const light = Palette._(
    ground: Colors.white,
    toolbar: Color(0xFFFAFAFA), // neutral-50
    line: Color(0xFFE5E5E5), // neutral-200
    active: Color(0xFFE5E5E5),
    muted: Color(0xFF737373), // neutral-500
  );

  static const dark = Palette._(
    ground: Color(0xFF0A0A0A), // neutral-950 — 웹 다크 바탕(main.css)과 같다
    toolbar: Color(0xFF171717), // neutral-900
    line: Color(0xFF262626), // neutral-800
    active: Color(0xFF262626),
    muted: Color(0xFFA3A3A3), // neutral-400
  );

  static Palette of(BuildContext context) =>
      MediaQuery.platformBrightnessOf(context) == Brightness.dark
      ? dark
      : light;
}

/// 페이지가 부르는 이름. 웹쪽은 이 한 이름만 안다.
const kChannel = 'MemoNative';

/// 공유 시트 보관함 (설계문서 §10.4). 툴바 브리지(kChannel)의 모양을 바꾸지 않으려고 따로 둔다 — 새 정보는 새 창으로.
/// 웹 → `{type:'pull'}` (꺼내 줘) · `{type:'ack', ids}` (서버에 저장했음)
const kInboxChannel = 'MemoInbox';

/// 웹/앱 배포 순서가 달라도 기존 툴바·보관함 계약은 바뀌지 않는다.
const kStartupChannel = 'MemoStartup';

/// 보관함을 들고 있는 네이티브 쪽 (ios/Shared/MemoInbox.swift, App Group)
const _inbox = MethodChannel('memo/inbox');
const _todoWidget = MethodChannel('memo/todo-widget');
const _external = MethodChannel('memo/external');

enum WebNavigationPolicy { allow, external, block }

int _effectivePort(Uri uri) {
  if (uri.hasPort) return uri.port;
  return uri.scheme == 'https' ? 443 : 80;
}

/// WebView 내부 탐색 및 JS 채널 호출을 허용할 정확한 출처인지 확인한다.
bool isTrustedMemoOrigin(Uri site, String? rawUrl) {
  if (rawUrl == null || rawUrl.isEmpty) return false;
  final uri = Uri.tryParse(rawUrl);
  if (uri == null || !uri.hasScheme || !uri.hasAuthority) return false;
  final scheme = uri.scheme.toLowerCase();
  if (scheme != 'http' && scheme != 'https') return false;
  if (uri.userInfo.isNotEmpty) return false;
  return scheme == site.scheme.toLowerCase() &&
      uri.host.toLowerCase() == site.host.toLowerCase() &&
      _effectivePort(uri) == _effectivePort(site);
}

/// WebView 탐색 분류 — 메모 앱 출처만 허용하고, 외부 http(s)/mailto 는 OS 브라우저로 넘기며, 그 외는 차단한다.
WebNavigationPolicy classifyWebNavigation(Uri site, String rawUrl) {
  final uri = Uri.tryParse(rawUrl);
  if (uri == null || !uri.hasScheme || uri.userInfo.isNotEmpty) {
    return WebNavigationPolicy.block;
  }
  if (isTrustedMemoOrigin(site, rawUrl)) {
    return WebNavigationPolicy.allow;
  }
  final scheme = uri.scheme.toLowerCase();
  if ((scheme == 'http' || scheme == 'https') && uri.hasAuthority) {
    return WebNavigationPolicy.external;
  }
  if (scheme == 'mailto') {
    return WebNavigationPolicy.external;
  }
  return WebNavigationPolicy.block;
}

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const MemoApp());
}

class MemoApp extends StatelessWidget {
  const MemoApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
    theme: ThemeData(brightness: Brightness.light),
    darkTheme: ThemeData(brightness: Brightness.dark),
    title: 'Memo',
    debugShowCheckedModeBanner: false,
    home: const Shell(),
  );
}

/// 웹이 알려주는 에디터 상태. 버튼 활성 표시에만 쓴다.
class EditorState {
  const EditorState({
    this.bold = false,
    this.italic = false,
    this.underline = false,
    this.strike = false,
    this.link = false,
    this.heading = 0,
    this.canUndo = false,
    this.canRedo = false,
    this.inList = false,
    this.inTaskItem = false,
    this.canIndent = false,
    this.canOutdent = false,
  });

  final bool bold;
  final bool italic;
  final bool underline;
  final bool strike;
  final bool link;
  final int heading;
  final bool canUndo;
  final bool canRedo;
  final bool inList;
  final bool inTaskItem;
  final bool canIndent;
  final bool canOutdent;

  /// 모르는 키는 무시하고, 없는 키는 false — 웹이 먼저 배포돼도, 앱이 먼저 깔려도 깨지지 않게
  factory EditorState.fromJson(Map<String, dynamic> j) => EditorState(
    bold: j['bold'] == true,
    italic: j['italic'] == true,
    underline: j['underline'] == true,
    strike: j['strike'] == true,
    link: j['link'] == true,
    heading: (j['heading'] as num?)?.toInt() ?? 0,
    canUndo: j['canUndo'] == true,
    canRedo: j['canRedo'] == true,
    inList: j['inList'] == true,
    inTaskItem: j['inTaskItem'] == true,
    canIndent: j['canIndent'] == true,
    canOutdent: j['canOutdent'] == true,
  );
}

class Shell extends StatefulWidget {
  const Shell({super.key});

  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> with WidgetsBindingObserver {
  late final WebViewController _web;
  late final StartupLoading _startup;
  final Uri _siteOrigin = Uri.parse(kSite);
  bool _awaitingDocumentStart = true;
  Uri _startPage = Uri.parse(kSite);

  /// 에디터에 포커스가 있는가 — 웹이 알려준다
  bool _focused = false;

  /// 첫 페이지를 못 불러온 이유. 있으면 웹뷰 위에 안내를 덮는다
  String? _loadError;

  /// 웹뷰 바탕으로 마지막에 넣은 색 — 같은 색을 매번 넣지 않게
  Color? _ground;
  EditorState _state = const EditorState();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _startup = StartupLoading(
      onChanged: () {
        if (mounted) setState(() {});
      },
    )..begin();
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setOnConsoleMessage((m) => debugPrint('[web] ${m.message}'))
      ..addJavaScriptChannel(
        kChannel,
        onMessageReceived: (m) => _onMessage(m.message),
      )
      ..addJavaScriptChannel(
        kInboxChannel,
        onMessageReceived: (m) => _onInboxMessage(m.message),
      )
      ..addJavaScriptChannel(
        kStartupChannel,
        onMessageReceived: (m) => _onStartupMessage(m.message),
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (request) {
            switch (classifyWebNavigation(_siteOrigin, request.url)) {
              case WebNavigationPolicy.allow:
                return NavigationDecision.navigate;
              case WebNavigationPolicy.external:
                if (request.isMainFrame) {
                  _openExternal(request.url);
                }
                return NavigationDecision.prevent;
              case WebNavigationPolicy.block:
                return NavigationDecision.prevent;
            }
          },
          /*
         * 🔴 웹 콘텐츠 프로세스가 죽으면 WKWebView 는 «빈 화면을 그대로 둔다» (pic-blog 와 같은 이유).
         */
          onPageStarted: (_) {
            if (!mounted) return;
            _awaitingDocumentStart = false;
            // SPA 내부 이동은 이 콜백을 부르지 않으므로 편집/자동저장에 관여하지 않는다.
            setState(() {
              _loadError = null;
              _focused = false;
            });
            _startup.begin();
          },
          onPageFinished: (_) => _probeStartup(),
          onWebResourceError: (e) {
            if (!mounted) return;
            if (e.errorType ==
                WebResourceErrorType.webContentProcessTerminated) {
              _retry();
              return;
            }
            /*
           * 🔴 첫 페이지를 못 불러오면 WKWebView 는 흰 화면을 그대로 둔다 — 서버가 꺼졌는지, 주소가 틀렸는지
           *    아무 말이 없다. 실제로 dev 서버 주소가 엉뚱한 IP 로 풀려 흰 화면에서 멈춘 적이 있다 (2026-10-07).
           *    이미지 하나 못 받은 것 같은 하위 요청 실패는 무시한다.
           */
            if (e.isForMainFrame ?? true) {
              _startup.fail();
              setState(() => _loadError = '${e.description} (${e.errorCode})');
            }
          },
        ),
      );

    // 가장자리 스와이프 뒤로가기를 끈다 — 저장 안 된 입력이 한 번에 날아가면 안 된다
    final platform = _web.platform;
    if (platform is WebKitWebViewController) {
      platform.setAllowsBackForwardNavigationGestures(false);
    }
    _loadInitialPage();
  }

  Future<void> _loadInitialPage() async {
    _todoWidget.setMethodCallHandler(_onTodoWidgetCall);
    String? path;
    try {
      path = await _todoWidget.invokeMethod<String>('initialize', kSite);
    } on MissingPluginException {
      // 위젯 브리지가 없는 실행 환경도 기존 시작 주소로 열린다.
    }
    if (!mounted) return;
    _startPage = _todoWidgetPage(path) ?? _startPage;
    await _web.loadRequest(_startPage);
  }

  Uri? _todoWidgetPage(String? path) {
    if (path == null) return null;
    if (path != '/todo') {
      final route = Uri.tryParse(path);
      if (route == null ||
          route.hasScheme ||
          route.hasAuthority ||
          route.hasQuery ||
          route.hasFragment ||
          !path.startsWith('/m/') ||
          route.pathSegments.length != 2 ||
          route.pathSegments[1].isEmpty) {
        return null;
      }
    }
    return Uri.parse(kSite).resolve(path);
  }

  Future<void> _onTodoWidgetCall(MethodCall call) async {
    final path = call.arguments;
    if (!mounted || call.method != 'open' || path is! String) return;
    final page = _todoWidgetPage(path);
    if (page == null) return;
    _startPage = page;
    await _web.loadRequest(page);
  }

  Future<bool> _isTrustedCurrentUrl() async {
    try {
      final current = await _web.currentUrl();
      return isTrustedMemoOrigin(_siteOrigin, current);
    } catch (_) {
      return false;
    }
  }

  Future<void> _openExternal(String url) async {
    try {
      await _external.invokeMethod<bool>('open', url);
    } on MissingPluginException {
      // 테스트 환경 등 네이티브 채널이 없는 경우 조용히 무시한다.
    }
  }

  Future<void> _onStartupMessage(String raw) async {
    if (!await _isTrustedCurrentUrl()) return;
    try {
      final message = jsonDecode(raw);
      if (message is! Map ||
          (message['type'] != 'ready' && message['type'] != 'error')) {
        return;
      }
    } catch (_) {
      return;
    }
    // 큐에 늦게 도착한 이전 문서의 메시지도 현재 문서 상태로 다시 확인한다.
    await _probeStartup();
  }

  Future<void> _probeStartup() async {
    if (!mounted || _awaitingDocumentStart || !_startup.visible) return;
    final generation = _startup.generation;
    try {
      final result = await _web.runJavaScriptReturningResult(
        'window.memoStartup && window.memoStartup.failed === true ? 2 : '
        '(window.memoStartup && window.memoStartup.ready === true ? 1 : 0)',
      );
      if (!mounted) return;
      _startup.acceptProbe(result, generation);
      if (_startup.phase == StartupPhase.failed && _loadError == null) {
        setState(() => _loadError = '첫 화면을 준비하는 중 오류가 발생했습니다.');
      }
    } catch (_) {
      // 문서 교체 중에는 JS 실행이 실패할 수 있다. 다음 ready/완료 콜백이나 안내를 기다린다.
    }
  }

  Future<void> _onMessage(String raw) async {
    if (!await _isTrustedCurrentUrl()) return;
    if (!mounted) return;
    Map<String, dynamic> msg;
    try {
      msg = jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return;
    }
    switch (msg['type']) {
      case 'focus':
        setState(() => _focused = true);
      case 'blur':
        setState(() => _focused = false);
      case 'state':
        setState(() => _state = EditorState.fromJson(msg));
    }
  }

  @override
  void dispose() {
    _startup.dispose();
    _todoWidget.setMethodCallHandler(null);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// 공유 시트에서 돌아오면 웹에 보관함을 확인하라고 알린다 (웹이 로그인돼 있으면 pull 한다)
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _web.runJavaScript('window.memoInbox && window.memoInbox.pull()');
    }
  }

  Future<void> _onInboxMessage(String raw) async {
    if (!await _isTrustedCurrentUrl()) return;
    Map<String, dynamic> msg;
    try {
      msg = jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return;
    }
    switch (msg['type']) {
      case 'pull':
        final items = await _inbox.invokeMethod<String>('peek') ?? '[]';
        if (items == '[]') return;
        // JSON 은 그대로 JS 식이다
        await _web.runJavaScript(
          'window.memoInbox && window.memoInbox.deliver($items)',
        );
      case 'ack':
        final ids = (msg['ids'] as List?)?.whereType<String>().toList() ?? [];
        if (ids.isNotEmpty) await _inbox.invokeMethod('remove', ids);
    }
  }

  void _retry() {
    _awaitingDocumentStart = true;
    setState(() => _loadError = null);
    _startup.begin();
    _web.loadRequest(_startPage);
  }

  /// 명령은 웹이 실행한다. 여기서는 이름(과 선택적 페이로드)만 보낸다.
  void _exec(String command, [String? payload]) {
    if (payload == null) {
      _web.runJavaScript(
        'window.memoEditor && window.memoEditor.exec(${jsonEncode(command)})',
      );
    } else {
      _web.runJavaScript(
        'window.memoEditor && window.memoEditor.exec(${jsonEncode(command)}, ${jsonEncode(payload)})',
      );
    }
  }

  /// 클립보드를 네이티브에서 읽어 붙여넣기 명령으로 넘긴다 — WKWebView 클립보드 권한 팝업을 피한다.
  Future<void> _paste(String command) async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final text = data?.text;
    if (!mounted || text == null || text.isEmpty) return;
    _exec(command, text);
  }

  void _dismissKeyboard() {
    FocusManager.instance.primaryFocus?.unfocus();
    _exec('blur');
  }

  @override
  Widget build(BuildContext context) {
    final keyboardUp = MediaQuery.viewInsetsOf(context).bottom > 0;

    final palette = Palette.of(context);
    // 웹이 그리기 전 잠깐 보이는 웹뷰 바탕도 맞춘다 — 다크에서 흰 번쩍임이 없게
    if (_ground != palette.ground) {
      _ground = palette.ground;
      _web.setBackgroundColor(palette.ground);
    }

    return AnnotatedRegion<SystemUiOverlayStyle>(
      // 상태바 글자색: 어두운 바탕엔 흰 글자
      value: palette == Palette.dark
          ? SystemUiOverlayStyle.light
          : SystemUiOverlayStyle.dark,
      child: Scaffold(
        backgroundColor: palette.ground,
        // 키보드만큼 몸통을 줄인다 — 그래서 툴바가 키보드 바로 위에 선다
        resizeToAvoidBottomInset: true,
        body: SafeArea(
          bottom: !keyboardUp,
          child: Column(
            children: [
              Expanded(
                child: Stack(
                  children: [
                    WebViewWidget(controller: _web),
                    if (_startup.visible && _loadError == null)
                      _StartupLoadingView(
                        palette: palette,
                        slow: _startup.phase == StartupPhase.slow,
                        onRetry: _retry,
                        onReveal: _startup.reveal,
                      ),
                    if (_loadError != null)
                      _LoadError(
                        palette: palette,
                        message: _loadError!,
                        onRetry: _retry,
                      ),
                  ],
                ),
              ),
              // 키보드가 올라오면 아래에서 올라오며 나타난다. 「동작 줄이기」 를 켰으면 바로 나타난다
              AnimatedSwitcher(
                duration: MediaQuery.disableAnimationsOf(context)
                    ? Duration.zero
                    : const Duration(milliseconds: 180),
                switchInCurve: Curves.easeOut,
                switchOutCurve: Curves.easeIn,
                transitionBuilder: (child, animation) => FadeTransition(
                  opacity: animation,
                  child: SizeTransition(
                    sizeFactor: animation,
                    alignment: Alignment.topCenter,
                    child: child,
                  ),
                ),
                child: _focused && keyboardUp
                    ? EditorToolbar(
                        key: const ValueKey('toolbar'),
                        palette: palette,
                        state: _state,
                        onCommand: _exec,
                        onPaste: _paste,
                        onDismissKeyboard: _dismissKeyboard,
                      )
                    : const SizedBox.shrink(key: ValueKey('none')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class EditorToolbar extends StatefulWidget {
  const EditorToolbar({
    super.key,
    required this.palette,
    required this.state,
    required this.onCommand,
    required this.onPaste,
    required this.onDismissKeyboard,
  });

  final Palette palette;
  final EditorState state;
  final void Function(String command) onCommand;
  final void Function(String pasteCommand) onPaste;
  final VoidCallback onDismissKeyboard;

  @override
  State<EditorToolbar> createState() => _EditorToolbarState();
}

class _EditorToolbarState extends State<EditorToolbar> {
  bool _pasteExpanded = false;

  void _triggerPaste(String command) {
    setState(() => _pasteExpanded = false);
    widget.onPaste(command);
  }

  @override
  Widget build(BuildContext context) {
    final palette = widget.palette;
    final state = widget.state;

    Widget button(
      String tooltip,
      Widget child, {
      VoidCallback? onTap,
      bool active = false,
      bool enabled = true,
      double minWidth = 44,
      EdgeInsetsGeometry padding = EdgeInsets.zero,
      Key? key,
    }) =>
        // 🔴 GestureDetector 로 받는다. 포커스를 요청하는 위젯(IconButton 등)을 쓰면 Flutter 포커스가
        //    옮겨가면서 웹뷰가 first responder 를 잃을 수 있다. 이 방식으로 실기기에서 탭 5번에 blur 0건 (스파이크 S1).
        Semantics(
          button: true,
          enabled: enabled,
          label: tooltip,
          child: GestureDetector(
            key: key,
            behavior: HitTestBehavior.opaque,
            onTap: enabled ? onTap : null,
            child: Container(
              constraints: BoxConstraints(minWidth: minWidth, minHeight: 44),
              height: 44,
              alignment: Alignment.center,
              padding: padding,
              margin: const EdgeInsets.symmetric(horizontal: 2),
              decoration: BoxDecoration(
                color: active ? palette.active : null,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Opacity(opacity: enabled ? 1 : 0.3, child: child),
            ),
          ),
        );

    Widget commandButton(
      String command,
      String tooltip,
      Widget child, {
      bool active = false,
      bool enabled = true,
      Key? key,
    }) => button(
      tooltip,
      child,
      key: key,
      active: active,
      enabled: enabled,
      onTap: () => widget.onCommand(command),
    );

    Text label(String s, {double size = 15}) => Text(
      s,
      style: TextStyle(fontSize: size, fontWeight: FontWeight.w600),
    );

    Widget divider() => Container(
      width: 1,
      margin: const EdgeInsets.symmetric(horizontal: 4, vertical: 11),
      color: palette.line,
    );

    return Container(
      height: 53,
      decoration: BoxDecoration(
        color: palette.toolbar,
        border: Border(top: BorderSide(color: palette.line)),
      ),
      child: Row(
        children: [
          Expanded(
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
              children: [
                // 블록 메뉴 — 웹이 「/」 를 넣어 연다. 키보드를 기호판으로 바꾸지 않아도 된다
                commandButton(
                  'block',
                  '블록 넣기',
                  const Icon(Icons.add, size: 22),
                  key: const ValueKey('toolbar-block'),
                ),
                // 목록/체크리스트 커서 시 들여쓰기·내어쓰기·완료 전환을 맨 앞에 노출한다
                if (state.inList) ...[
                  divider(),
                  commandButton(
                    'outdent',
                    '내어쓰기',
                    const Icon(Icons.format_indent_decrease, size: 22),
                    enabled: state.canOutdent,
                    key: const ValueKey('toolbar-outdent'),
                  ),
                  commandButton(
                    'indent',
                    '들여쓰기',
                    const Icon(Icons.format_indent_increase, size: 22),
                    enabled: state.canIndent,
                    key: const ValueKey('toolbar-indent'),
                  ),
                  if (state.inTaskItem)
                    commandButton(
                      'toggleTask',
                      '완료 전환',
                      const Icon(Icons.check_box_outlined, size: 22),
                      key: const ValueKey('toolbar-toggle-task'),
                    ),
                ],
                divider(),
                commandButton('h1', '제목 1', label('H1'), active: state.heading == 1),
                commandButton('h2', '제목 2', label('H2'), active: state.heading == 2),
                commandButton('h3', '제목 3', label('H3'), active: state.heading == 3),
                divider(),
                commandButton(
                  'bold',
                  '굵게',
                  const Icon(Icons.format_bold, size: 22),
                  active: state.bold,
                ),
                commandButton(
                  'italic',
                  '기울임',
                  const Icon(Icons.format_italic, size: 22),
                  active: state.italic,
                ),
                commandButton(
                  'underline',
                  '밑줄',
                  const Icon(Icons.format_underlined, size: 22),
                  active: state.underline,
                ),
                commandButton(
                  'strike',
                  '취소선',
                  const Icon(Icons.format_strikethrough, size: 22),
                  active: state.strike,
                ),
                divider(),
                commandButton(
                  'link',
                  '링크',
                  const Icon(Icons.link, size: 22),
                  active: state.link,
                ),
                commandButton(
                  'image',
                  '이미지',
                  const Icon(Icons.image_outlined, size: 22),
                ),
                // 포커스를 뺏는 팝업/시트 대신 툴바 안에서 인라인 확장한다
                if (_pasteExpanded) ...[
                  button(
                    '서식 없이 붙여넣기',
                    label('텍스트', size: 13),
                    key: const ValueKey('toolbar-paste-plain'),
                    active: true,
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    onTap: () => _triggerPaste('pastePlain'),
                  ),
                  button(
                    'Markdown으로 붙여넣기',
                    label('MD', size: 13),
                    key: const ValueKey('toolbar-paste-markdown'),
                    active: true,
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    onTap: () => _triggerPaste('pasteMarkdown'),
                  ),
                  button(
                    '붙여넣기 닫기',
                    const Icon(Icons.close, size: 18),
                    key: const ValueKey('toolbar-paste-close'),
                    onTap: () => setState(() => _pasteExpanded = false),
                  ),
                ] else
                  button(
                    '붙여넣기 방식',
                    const Icon(Icons.content_paste_outlined, size: 20),
                    key: const ValueKey('toolbar-paste-open'),
                    onTap: () => setState(() => _pasteExpanded = true),
                  ),
                divider(),
                commandButton(
                  'undo',
                  '실행 취소',
                  const Icon(Icons.undo, size: 20),
                  enabled: state.canUndo,
                ),
                commandButton(
                  'redo',
                  '다시 실행',
                  const Icon(Icons.redo, size: 20),
                  enabled: state.canRedo,
                ),
              ],
            ),
          ),
          Container(
            decoration: BoxDecoration(
              border: Border(left: BorderSide(color: palette.line)),
            ),
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: button(
              '키보드 닫기',
              const Icon(Icons.keyboard_hide_outlined, size: 22),
              key: const ValueKey('toolbar-dismiss-keyboard'),
              onTap: widget.onDismissKeyboard,
            ),
          ),
        ],
      ),
    );
  }
}

/// 웹뷰가 화면을 준비할 동안 네트워크 이미지 없이 바로 그릴 수 있는 표식을 둔다.
class _StartupLoadingView extends StatelessWidget {
  const _StartupLoadingView({
    required this.palette,
    required this.slow,
    required this.onRetry,
    required this.onReveal,
  });

  final Palette palette;
  final bool slow;
  final VoidCallback onRetry;
  final VoidCallback onReveal;

  @override
  Widget build(BuildContext context) => Container(
    color: palette.ground,
    alignment: Alignment.center,
    padding: const EdgeInsets.all(32),
    child: Semantics(
      liveRegion: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Image.asset(
            'assets/memo-logo.png',
            width: 48,
            height: 48,
            excludeFromSemantics: true,
          ),
          const SizedBox(height: 8),
          const Text(
            'memo',
            style: TextStyle(fontSize: 28, fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 24),
          if (!slow)
            SizedBox(
              width: 18,
              height: 18,
              child: MediaQuery.disableAnimationsOf(context)
                  ? Icon(Icons.more_horiz, size: 18, color: palette.muted)
                  : CircularProgressIndicator(
                      strokeWidth: 2,
                      color: palette.muted,
                    ),
            ),
          const SizedBox(height: 12),
          Text(
            slow ? '화면 준비가 평소보다 오래 걸리고 있습니다' : '메모를 준비하고 있어요',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 14, color: palette.muted),
          ),
          if (slow) ...[
            const SizedBox(height: 8),
            Text(
              '다시 시도하거나 현재 웹 화면을 확인할 수 있습니다.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12, color: palette.muted),
            ),
            const SizedBox(height: 20),
            FilledButton(onPressed: onRetry, child: const Text('다시 시도')),
            const SizedBox(height: 8),
            OutlinedButton(onPressed: onReveal, child: const Text('웹 화면 보기')),
          ],
        ],
      ),
    ),
  );
}

/// 첫 페이지를 못 불러왔을 때 — 흰 화면 대신 이유와 다시 시도를 보여준다
class _LoadError extends StatelessWidget {
  const _LoadError({
    required this.palette,
    required this.message,
    required this.onRetry,
  });

  final Palette palette;
  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Container(
    color: palette.ground,
    alignment: Alignment.center,
    padding: const EdgeInsets.all(32),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(Icons.cloud_off_outlined, size: 40, color: palette.muted),
        const SizedBox(height: 12),
        const Text(
          '메모를 불러오지 못했습니다',
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 6),
        Text(kSite, style: TextStyle(fontSize: 13, color: palette.muted)),
        const SizedBox(height: 4),
        Text(
          message,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: palette.muted),
        ),
        const SizedBox(height: 20),
        FilledButton(onPressed: onRetry, child: const Text('다시 시도')),
      ],
    ),
  );
}
