// The report after a problem and the lines for the Terminal. No window is shown, and the clipboard of the Mac stays as it is.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface TestApp : AMCStudioDelegate
@property (copy) NSString *log, *folderNow;
@property (strong) NSURL *place;
@property (strong) NSMutableArray<NSString *> *told;
@property (strong) NSPasteboard *board;
@property (strong) NSAlert *shown;
@property NSModalResponse answer;
@end
@implementation TestApp
- (NSString *)logPath { return self.log; }
- (NSString *)workspaceDir { return self.folderNow; }
- (NSPasteboard *)pasteboard { return self.board; }
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.told addObject:[NSString stringWithFormat:@"%@. %@", message, detail]]; }
- (void)askWhereToSave:(NSString *)name done:(void (^)(NSURL *))done { assert([name isEqual:@"AMC report.txt"]); done(self.place); }
- (void)showSheet:(NSAlert *)alert on:(NSWindow *)window done:(void (^)(NSModalResponse))done { self.shown = alert; done(self.answer); }
- (void)clearStatus {}
@end

static void needs(BOOL right, NSString *what) {
  if (right) return;
  fprintf(stderr, "Wrong: %s\n", what.UTF8String);
  exit(1);
}
static NSButton *button(NSView *view, NSString *title) {
  if ([view isKindOfClass:NSButton.class] && [((NSButton *)view).title isEqual:title]) return (NSButton *)view;
  for (NSView *inside in view.subviews) { NSButton *found = button(inside, title); if (found) return found; }
  return nil;
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    // Made-up values. Each line has one, and none may be left. The parts are joined here, so no scan takes them for real ones.
    NSString *secret = @"Zq7Vx2", *run = @"Ab3dEf5hIj7lMn9pQr1tUv3xYz5bCd7f";
    NSString *home = @"/Users/kim";
    for (NSString *line in @[
      @"open http://127.0.0.1:3232/console/chat#start=%@", @"http://127.0.0.1:3232/console/login#owner=%@&next=1", @"next=%%23start%%3D%@",
      @"AMC_VAULT_PASSPHRASE=two words %@", @"Password: %@", @"Vault passphrase:\n\n  %@", @"{\"password\": \"%@\"}", @"//registry.example/:_authToken=%@", @"export OPENAI_API_KEY='%@'",
      @"set-cookie: amc_session=%@; Path=/", @"amc login --password %@", @"check code: %@", @"Authorization: Digest %@", @"sent Bearer %@", @"proxy http://kim:%@@proxy.example:8080/",
      @"proxy http://kim:a@%@@proxy.example", @"key sk-" @"ant-%@-tail", @"pass\x1b[1mword\x1b[0m=%@",
      @"-----BEGIN " @"PRIVATE KEY-----\nMC4C/%@\nAQ+/\n-----END PRIVATE" @" KEY-----", @"-----BEGIN " @"PRIVATE KEY-----\nMC4C/%@", @"MC4C/%@\n-----END PRIVATE" @" KEY-----\nafter"]) {
      NSString *clean = AMCCleanLog([NSString stringWithFormat:line, secret], home);
      needs([clean rangeOfString:secret].length == 0 && [clean containsString:@"[taken out]"], [@"kept a secret in " stringByAppendingString:line]);
    }
    for (NSString *line in @[@"got %@", @"code %@.", @"a/%@/b"])
      needs([AMCCleanLog([NSString stringWithFormat:line, run], home) rangeOfString:run].length == 0, @"kept a long run");
    // What helps somebody stays as it was.
    for (NSString *line in @[@"2026-12-24 20:47:48 Using Node.js v22.23.1 at /opt/homebrew/bin/node", @"npm error code E404", @"  code: 'MODULE_NOT_FOUND',", @"Studio exited (exit code: 1)", @"npm error network connect ETIMEDOUT 104.16.0.34:443",
      @"AMC is running. Open http://127.0.0.1:4920/console", @"create your owner account; it asks for the password you will sign in with.", @"agent-maturity-compass-1.2.0.tgz",
      @"Another program uses port 3232", @"/Users/kimberly/Projects/loans", @"AMC_EXPECTED_MONITOR_FINGERPRINT"])
      needs([AMCCleanLog(line, home) isEqual:line], [@"changed " stringByAppendingString:line]);
    needs([AMCCleanLog(@"at /Users/kim/Library and /Users/kim", home) isEqual:@"at ~/Library and ~"], @"home folder");
    needs([AMCCleanLog(@"after -----END PRIVATE" @" KEY-----\nnext", home) hasSuffix:@"\nnext"], @"the line after a key");

    NSString *late = [[@"" stringByPaddingToLength:1 << 20 withString:@"words of a log\n" startingAtIndex:0] stringByAppendingFormat:@"MC4C/%@\n-----END PRIVATE" @" KEY-----\nafter", secret];
    needs([AMCCleanLog(late, home) isEqual:@"[taken out]\nafter"], @"the end of a key far down");

    NSMutableArray *many = [NSMutableArray array];
    for (int i = 1; i <= 10000; i++) [many addObject:[NSString stringWithFormat:@"line %d", i]];
    NSArray *cut = [AMCReport(@{@"AMC": @"AMC 1.2.0"}, [many componentsJoinedByString:@"\n"], home) componentsSeparatedByString:@"\n"];
    needs([cut[0] isEqual:@"AMC: AMC 1.2.0"] && [cut[2] isEqual:@"Node.js: not found"] && [cut[6] isEqual:@"The last 400 lines of the log:"] &&
      [cut[7] isEqual:@"line 9601"] && [cut[406] isEqual:@"line 10000"] && cut.count == 408, @"the cut");
    needs([AMCReport(@{}, nil, home) hasSuffix:@"\n\nThere is no log yet.\n"], @"no log");

    // The Terminal gets a name as it is, whatever it holds.
    NSString *root = [NSProcessInfo.processInfo.environment[@"TEST_ROOT"] stringByResolvingSymlinksInPath];
    NSFileManager *files = NSFileManager.defaultManager;
    for (NSString *name in @[@"it's", @"$(touch hacked)", @"`touch hacked`", @"-rf", @"a b\"c", @"new\\n;touch hacked"]) {
      NSString *folder = [root stringByAppendingPathComponent:name];
      assert([files createDirectoryAtPath:[folder stringByAppendingPathComponent:@"node_modules/.bin"] withIntermediateDirectories:YES attributes:nil error:nil]);
      NSString *lines = AMCTerminalLines(folder, folder);
      needs([lines componentsSeparatedByString:@"\n"].count == 2, @"two lines");
      for (NSString *shell in @[@"/bin/zsh", @"/bin/bash"]) {
        NSTask *task = [NSTask new];
        NSPipe *said = [NSPipe pipe];
        task.executableURL = [NSURL fileURLWithPath:shell];
        task.arguments = @[@"-c", [lines stringByAppendingString:@" && pwd && printf '%s' \"${PATH##*:}\""]];
        task.currentDirectoryURL = [NSURL fileURLWithPath:root];
        task.standardOutput = said;
        assert([task launchAndReturnError:nil]);
        NSString *text = [[NSString alloc] initWithData:[said.fileHandleForReading readDataToEndOfFile] encoding:NSUTF8StringEncoding];
        [task waitUntilExit];
        needs([text isEqual:[NSString stringWithFormat:@"%@\n%@/node_modules/.bin", folder, folder]], [@"the Terminal read " stringByAppendingString:text]);
        needs(![files fileExistsAtPath:[root stringByAppendingPathComponent:@"hacked"]] && ![files fileExistsAtPath:[folder stringByAppendingPathComponent:@"hacked"]], @"a name ran");
      }
    }
    needs(!AMCTerminalLines(@"/a", @"/b\nc") && !AMCTerminalLines(@"/a", @"/b\x03") && !AMCTerminalLines(nil, @"/b") && !AMCTerminalLines(@"/a", @"b"), @"names it refuses");

    TestApp *app = [TestApp new];
    app.told = [NSMutableArray array];
    app.board = [NSPasteboard pasteboardWithUniqueName];
    NSView *panel = [app buildOverlay:NSMakeRect(0, 0, 900, 700)];
    NSButton *save = button(panel, @"Save a Report…");
    [app showProgress:@"Starting the record book"];
    needs(save && save.hiddenOrHasHiddenAncestor && button(panel, @"Show Logs").hiddenOrHasHiddenAncestor, @"no report while AMC starts");
    [app showProblem:@"AMC needs Node.js 20 or newer, which was not found" action:@"Retry"];
    needs(!save.hiddenOrHasHiddenAncestor && !button(panel, @"Show Logs").hiddenOrHasHiddenAncestor, @"a report after a problem");

    // Nothing was ever installed: no Node.js and no log. It still gives a report.
    app.log = [root stringByAppendingPathComponent:@"none.log"];
    [save performClick:nil];
    needs(app.told.count == 0, @"no words when the person chose no place");
    app.place = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:@"report.txt"]];
    [save performClick:nil];
    NSString *(^saved)(void) = ^{ return [NSString stringWithContentsOfURL:app.place encoding:NSUTF8StringEncoding error:nil]; };
    needs([saved() containsString:@"\nNode.js: not found\n"] && [saved() containsString:@"\nProblem: AMC needs Node.js 20 or newer\n"] && [saved() hasSuffix:@"There is no log yet.\n"], @"the first report");
    needs([app.told.lastObject containsString:@"Read the report before you send it. It holds names of folders."], @"the words after it");
    // A log with a sign that is no UTF-8, longer than what the app reads.
    NSMutableData *log = [NSMutableData dataWithLength:3 << 20];
    memset(log.mutableBytes, 'x', log.length);
    [log appendData:[[NSString stringWithFormat:@"\nPassword: %@\n\xc3\xa4 last line ", secret] dataUsingEncoding:NSUTF8StringEncoding]];
    [log appendBytes:"\xff\n" length:2];
    app.log = [root stringByAppendingPathComponent:@"studio.log"];
    [log writeToFile:app.log atomically:YES];
    [save performClick:nil];
    needs([saved() containsString:@"last line"] && [saved() rangeOfString:secret].length == 0 && saved().length < (1 << 20) + 1000, @"a long log");
    // The app reads the last megabyte. It begins inside a password line here, and in a letter of two bytes there.
    for (NSString *line in @[[NSString stringWithFormat:@"Password: %@ %@ %@", secret, secret, secret], @"äääääa"]) {
      NSMutableData *half = [[line dataUsingEncoding:NSUTF8StringEncoding] mutableCopy];
      NSMutableData *rest = [NSMutableData dataWithLength:(1 << 20) - 11];
      memset(rest.mutableBytes, '-', rest.length);
      memcpy(rest.mutableBytes, "\n", 1);
      [half appendData:rest];
      [half appendData:[@"\nend ä" dataUsingEncoding:NSUTF8StringEncoding]];
      [half writeToFile:app.log atomically:YES];
      [save performClick:nil];
      needs([saved() hasSuffix:@"\nend ä\n"] && [saved() rangeOfString:@"Vx2"].length == 0 && [saved() rangeOfString:@"Ã"].length == 0, @"the first half line");
    }
    app.place = [NSURL fileURLWithPath:[root stringByAppendingPathComponent:@"none/report.txt"]];
    [save performClick:nil];
    needs([app.told.lastObject hasPrefix:@"AMC could not save the report."], @"a place that is closed");

    [app.told removeAllObjects];
    [app showTerminalLines:nil];
    needs([app.told.lastObject hasPrefix:@"AMC is not installed yet."] && !app.shown, @"no lines before the first start");
    app.folderNow = [root stringByAppendingPathComponent:@"it's"];
    app.info = @{@"AMC_RUNTIME_DIR": app.folderNow};
    [files createFileAtPath:[app.folderNow stringByAppendingPathComponent:@"node_modules/.bin/amc"] contents:NSData.data attributes:@{NSFilePosixPermissions: @0755}];
    app.answer = NSAlertSecondButtonReturn;
    [app showTerminalLines:nil];
    needs(app.shown && ![app.board stringForType:NSPasteboardTypeString], @"Close copies nothing");
    app.answer = NSAlertFirstButtonReturn;
    [app showTerminalLines:nil];
    needs([[app.board stringForType:NSPasteboardTypeString] isEqual:AMCTerminalLines(app.folderNow, app.folderNow)], @"the copied lines");
    [app.board releaseGlobally];
  }
  puts("The report is right");
}
