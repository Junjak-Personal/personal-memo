import 'package:flutter_test/flutter_test.dart';
import 'package:memo/main.dart';

void main() {
  final prodSite = Uri.parse('https://memo.jun-devlog.win');

  group('iOS WebView origin & navigation policy', () {
    test('allows exact same origin for navigation and JS bridge calls', () {
      expect(isTrustedMemoOrigin(prodSite, 'https://memo.jun-devlog.win/'), isTrue);
      expect(isTrustedMemoOrigin(prodSite, 'https://memo.jun-devlog.win/m/01ABC'), isTrue);
      expect(isTrustedMemoOrigin(prodSite, 'https://memo.jun-devlog.win:443/todo'), isTrue);
      expect(
        classifyWebNavigation(prodSite, 'https://memo.jun-devlog.win/m/01ABC'),
        WebNavigationPolicy.allow,
      );
    });

    test('routes external http/https/mailto and sibling subdomains outside WebView', () {
      for (final url in [
        'https://example.com',
        'http://memo.jun-devlog.win/',
        'https://memo-test.jun-devlog.win/',
        'https://memo.jun-devlog.win:8443/',
        'https://memo.jun-devlog.win.evil.test/',
        'mailto:test@example.com',
      ]) {
        expect(isTrustedMemoOrigin(prodSite, url), isFalse, reason: url);
        expect(classifyWebNavigation(prodSite, url), WebNavigationPolicy.external, reason: url);
      }
    });

    test('blocks dangerous schemes and userinfo URLs', () {
      for (final url in [
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,<script>alert(1)</script>',
        'about:blank',
        'https://memo.jun-devlog.win@evil.test/',
        'tel:1234',
        '',
      ]) {
        expect(isTrustedMemoOrigin(prodSite, url), isFalse, reason: url);
        expect(classifyWebNavigation(prodSite, url), WebNavigationPolicy.block, reason: url);
      }
    });
  });
}
