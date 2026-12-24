// A case file from the Finder goes into the real checker page, in a real WebKit view that nobody sees. Arguments: the page, a folder.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface Frame : NSObject
@property (strong) id attachedSheet;
@end
@implementation Frame
- (BOOL)isVisible { return YES; }
- (BOOL)makeFirstResponder:(id)view { return YES; }
@end
@interface TestApp : AMCStudioDelegate
@property (strong) NSMutableArray<NSString *> *told, *went;
@property NSUInteger choosers;
@property (copy) NSURL *chosen; // in File, Check a File
@property BOOL loaded, looks;
@end
@implementation TestApp
- (void)openAMC:(id)sender {}
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.told addObject:message]; }
// AMC answers with a person as soon as `looks` is on.
- (void)refreshStatus { if (self.looks) [super refreshStatus]; }
- (void)runMenuScript:(NSString *)reason done:(void (^)(id))done { done(@{@"who": @"owner", @"rows": @[]}); }
- (void)loadPage:(NSString *)page { [self.went addObject:page]; }
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple on:(NSWindow *)window completion:(void (^)(NSArray<NSURL *> *))finish { self.choosers++; finish(check && !multiple && self.chosen ? @[self.chosen] : nil); }
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation { self.loaded = YES; }
@end

static void until(BOOL (^ready)(void)) {
  for (int i = 0; !ready() && i < 1500; i++) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  assert(ready());
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSURL *folder = [NSURL fileURLWithPath:@(argv[2]) isDirectory:YES];
    NSURL *(^put)(NSString *) = ^(NSString *name) {
      NSURL *file = [folder URLByAppendingPathComponent:name];
      assert([@"sealed words" writeToURL:file atomically:YES encoding:NSUTF8StringEncoding error:nil]);
      return file;
    };
    NSURL *sealed = put(@"Größe 1.amcaudit"), *second = put(@"two.AMCAUDIT"), *dir = [folder URLByAppendingPathComponent:@"folder.amcaudit" isDirectory:YES];
    assert([NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:NO attributes:nil error:nil]);

    TestApp *app = [TestApp new];
    app.told = [NSMutableArray array]; app.went = [NSMutableArray array];
    app.mode = @"workspace";
    app.studioURL = @"http://127.0.0.1:3232/console/";
    app.overlay = [AMCStartPanel new];
    app.overlay.hidden = YES;
    app.menuScript = [[NSString stringWithContentsOfFile:@"scripts/desktop/menu.js" encoding:NSUTF8StringEncoding error:nil] stringByAppendingString:@"\n"];
    app.window = (id)[Frame new];
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    app.webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 900, 700) configuration:configuration];
    app.webView.UIDelegate = app;
    app.webView.navigationDelegate = app;
    NSString *html = [NSString stringWithContentsOfFile:@(argv[1]) encoding:NSUTF8StringEncoding error:nil];
    void (^stand)(NSString *) = ^(NSString *page) {
      app.loaded = NO;
      [app.webView loadHTMLString:html baseURL:[NSURL URLWithString:page relativeToURL:[NSURL URLWithString:app.studioURL]].absoluteURL];
      until(^BOOL { return app.loaded && !app.webView.loading; });
    };
    id (^run)(NSString *) = ^id(NSString *script) {
      __block BOOL done = NO;
      __block id value = nil;
      [app.webView callAsyncJavaScript:script arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) { assert(!error); value = result; done = YES; }];
      until(^BOOL { return done; });
      return value;
    };
    void (^press)(NSArray *) = ^(NSArray *files) {
      [app application:NSApp openURLs:files];
      [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    };
    NSString *held = @"const file = document.getElementById('evidence').files[0]; return file ? file.name.normalize('NFC') + '|' + await file.text() : '';";

    // Refused: two files, another ending, a folder, a file that is gone.
    press(@[sealed, second]);
    assert([app.told isEqual:@[@"AMC checks one file at a time."]]);
    for (NSURL *file in @[put(@"run.json"), dir, [folder URLByAppendingPathComponent:@"gone.amcaudit"]]) {
      press(@[file]);
      assert([app.told.lastObject isEqual:@"AMC does not know this file."]);
    }
    app.mode = @"demo";
    press(@[sealed]);
    assert([app.told.lastObject isEqual:@"The demo checks no files."] && app.told.count == 5 && !AMCFileToCheck);
    app.mode = @"workspace";

    // The file waits on every other page, then goes in once, with the cursor in the field for the code.
    stand(@"chat");
    press(@[sealed]);
    [app openWaitingPage];
    assert([app.went isEqual:@[@"assets/desktop-check.html"]]);
    [app giveFileToChecker];
    assert(AMCFileToCheck);
    stand(@"assets/desktop-check.html");
    app.looks = YES;
    [app refreshStatus];
    app.looks = NO;
    until(^BOOL { return !AMCFileInHand && [run(held) length]; });
    assert([run(held) isEqual:@"Größe 1.amcaudit|sealed words"] && !app.choosers && app.told.count == 5);
    assert([run(@"return document.activeElement.id + '|' + document.getElementById('status').textContent") isEqual:@"code|"]);
    // The next press belongs to the person.
    [app runScript:@"return desktopCheck(expected);" with:@{} done:^(id pressed) {}];
    until(^BOOL { return app.choosers == 1; });
    [app giveFileToChecker];
    assert(!AMCFileInHand);

    // File, Check a File: the chooser of the checker, so a saved run counts too.
    [app chooseCaseFile:nil];
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    assert(app.choosers == 2 && !AMCFileToCheck);
    app.chosen = [folder URLByAppendingPathComponent:@"run.json"];
    [app chooseCaseFile:nil];
    until(^BOOL { return [AMCFileToCheck isEqual:app.chosen]; });

    // A link that comes later takes the place of the file.
    press(@[second]);
    press(@[[NSURL URLWithString:@"amc://approvals"]]);
    assert(!AMCFileToCheck);
    // After ten minutes nobody expects the file any more.
    press(@[second]);
    AMCWaitingSince = [NSDate dateWithTimeIntervalSinceNow:-601];
    [app openWaitingPage];
    assert(!AMCFileToCheck && app.went.count == 1);
  }
  puts("The case file is right");
  return 0;
}
