import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:memo/main.dart';

void main() {
  test('EditorState.fromJson은 구버전 페이로드와 신규 목록 필드를 모두 안전하게 해석한다', () {
    final legacy = EditorState.fromJson({
      'bold': true,
      'heading': 2,
      'canUndo': true,
      'unknownFutureField': 'ignored',
    });
    expect(legacy.bold, isTrue);
    expect(legacy.heading, 2);
    expect(legacy.canUndo, isTrue);
    expect(legacy.inList, isFalse);
    expect(legacy.inTaskItem, isFalse);
    expect(legacy.canIndent, isFalse);
    expect(legacy.canOutdent, isFalse);

    final listState = EditorState.fromJson({
      'inList': true,
      'inTaskItem': true,
      'canIndent': true,
      'canOutdent': false,
    });
    expect(listState.inList, isTrue);
    expect(listState.inTaskItem, isTrue);
    expect(listState.canIndent, isTrue);
    expect(listState.canOutdent, isFalse);
  });

  testWidgets('EditorToolbar는 목록 상태에서 들여쓰기·내어쓰기·완료 전환을 노출하고 44px 이상 터치 영역을 유지한다', (
    tester,
  ) async {
    final commands = <String>[];
    final pastes = <String>[];
    var dismissed = 0;

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: EditorToolbar(
              palette: Palette.light,
              state: const EditorState(
                inList: true,
                inTaskItem: true,
                canIndent: true,
                canOutdent: true,
                canUndo: true,
              ),
              onCommand: commands.add,
              onPaste: pastes.add,
              onDismissKeyboard: () => dismissed++,
            ),
          ),
        ),
      ),
    );

    final indentFinder = find.byKey(const ValueKey('toolbar-indent'));
    final outdentFinder = find.byKey(const ValueKey('toolbar-outdent'));
    final taskFinder = find.byKey(const ValueKey('toolbar-toggle-task'));
    final dismissFinder = find.byKey(const ValueKey('toolbar-dismiss-keyboard'));

    expect(indentFinder, findsOneWidget);
    expect(outdentFinder, findsOneWidget);
    expect(taskFinder, findsOneWidget);
    expect(tester.getSize(indentFinder).width, greaterThanOrEqualTo(44));
    expect(tester.getSize(indentFinder).height, greaterThanOrEqualTo(44));
    expect(tester.getSize(dismissFinder).width, greaterThanOrEqualTo(44));
    expect(tester.getSize(dismissFinder).height, greaterThanOrEqualTo(44));

    await tester.tap(indentFinder);
    await tester.tap(outdentFinder);
    await tester.tap(taskFinder);
    await tester.tap(dismissFinder);
    await tester.pump();

    expect(commands, ['indent', 'outdent', 'toggleTask']);
    expect(dismissed, 1);
  });

  testWidgets('EditorToolbar 붙여넣기 버튼은 인라인으로 확장되어 텍스트·Markdown 붙여넣기를 실행한다', (
    tester,
  ) async {
    final pastes = <String>[];

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 900,
            child: EditorToolbar(
              palette: Palette.light,
              state: const EditorState(),
              onCommand: (_) {},
              onPaste: pastes.add,
              onDismissKeyboard: () {},
            ),
          ),
        ),
      ),
    );

    final pasteOpen = find.byKey(const ValueKey('toolbar-paste-open'));
    await tester.ensureVisible(pasteOpen);
    await tester.tap(pasteOpen);
    await tester.pump();

    final pastePlain = find.byKey(const ValueKey('toolbar-paste-plain'));
    final pasteMd = find.byKey(const ValueKey('toolbar-paste-markdown'));
    expect(pastePlain, findsOneWidget);
    expect(pasteMd, findsOneWidget);

    await tester.tap(pastePlain);
    await tester.pump();
    expect(pastes, ['pastePlain']);
    expect(find.byKey(const ValueKey('toolbar-paste-open')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('toolbar-paste-open')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('toolbar-paste-markdown')));
    await tester.pump();
    expect(pastes, ['pastePlain', 'pasteMarkdown']);
  });
}
