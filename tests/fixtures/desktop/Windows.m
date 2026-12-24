// More windows of the Mac app. They are built and never shown. Nothing listens at port 1, so a page can fail to load.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface Click : NSObject // stands in for a press on a link, and for the frames around it
@property (strong) id sourceFrame, targetFrame, request;
@property BOOL isMainFrame, shouldPerformDownload;
@property WKNavigationType navigationType;
@property NSEventModifierFlags modifierFlags;
@end
@implementation Click
@end

@interface TestApp : AMCStudioDelegate
@property (strong) NSMutableArray *told, *outside, *sheets, *shown;
@property (strong) NSWindow *front; // what macOS calls the main window
@property NSModalResponse answer;
@property NSUInteger problems, looks;
@property (strong) NSDictionary *says; // what the launcher says to a start
@end
@implementation TestApp
- (NSWindow *)mainWindow { return self.front; }
- (void)showWindow:(NSWindow *)window { [self.shown addObject:window]; self.front = window; }
- (void)openAMC:(id)sender { self.front = self.window; }
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.told addObject:message]; }
- (void)openOutside:(NSURL *)url { [self.outside addObject:url.absoluteString]; }
- (void)runLauncher:(NSString *)mode onLine:(void (^)(NSString *, NSString *))onLine done:(void (^)(int))done {
  for (NSString *key in self.says) onLine(key, self.says[key]);
  if (self.says) done(0);
}
- (void)showProblem:(NSString *)text action:(NSString *)action { self.problems++; }
- (void)refreshStatus { self.looks++; }
- (void)showSheet:(NSAlert *)alert on:(NSWindow *)window done:(void (^)(NSModalResponse))done {
  [self.sheets addObject:@[window, alert.messageText]];
  if (self.answer) done(self.answer);
}
- (NSUserDefaults *)choices { return nil; }
@end

static void until(BOOL (^ready)(void)) {
  for (int i = 0; !ready() && i < 1500; i++) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  assert(ready());
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    app.told = [NSMutableArray array]; app.outside = [NSMutableArray array]; app.sheets = [NSMutableArray array]; app.shown = [NSMutableArray array];
    app.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1200, 800) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
    [app dressWindow:app.window];
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    [app hearPrint:configuration];
    app.webView = [app putPageInto:app.window configuration:configuration];
    app.overlay = [AMCStartPanel new];
    NSURL *(^at)(NSString *) = ^(NSString *page) { return [NSURL URLWithString:page relativeToURL:[NSURL URLWithString:@"http://127.0.0.1:1/console/"]].absoluteURL; };
    NSString *(^asked)(WKWebView *) = ^NSString *(WKWebView *page) { return page.URL.absoluteString; };
    NSMenuItem *(^line)(SEL) = ^(SEL action) { return [[NSMenuItem alloc] initWithTitle:@"" action:action keyEquivalent:@""]; };
    void (^run)(void) = ^{ // AMC runs, and the first window shows a page
      app.busy = app.terminating = NO;
      app.mode = @"workspace";
      app.studioURL = @"http://127.0.0.1:1/console/";
      app.overlay.hidden = YES;
      app.front = app.window;
      __block BOOL there = NO;
      [app.webView loadHTMLString:@"<title>One</title>" baseURL:at(@"home")];
      until(^BOOL { there = !app.webView.loading && [app isConsoleURL:app.webView.URL]; return there; });
    };

    // Nothing opens before AMC runs, and no address of somebody else.
    app.overlay.hidden = YES;
    [app newWindow:nil];
    assert(!app.shown.count && ![app validateMenuItem:line(@selector(newWindow:))]);
    run();
    assert([app validateMenuItem:line(@selector(newWindow:))]);
    for (NSString *other in @[@"http://127.0.0.1:2/console/chat", @"https://example.com/", @"file:///etc/hosts"]) [app openWindow:[NSURL URLWithString:other]];
    assert(!app.shown.count && !app.told.count);

    // The page is a new chat, with the sign-in and the rules of the first window. When it does not load, only that window says so.
    [app newWindow:nil];
    assert(app.shown.count == 1);
    AMCWindow *second = app.shown[0];
    assert([asked(second.page) isEqual:@"http://127.0.0.1:1/console/chat?chat=new"]);
    assert(second.page.configuration.websiteDataStore == app.webView.configuration.websiteDataStore);
    assert(second.page.configuration.userContentController == app.webView.configuration.userContentController);
    assert(second.page.navigationDelegate == app && second.page.UIDelegate == app);
    until(^BOOL { return app.sheets.count == 1; });
    assert(app.sheets[0][0] == second && [app.sheets[0][1] isEqual:@"AMC could not open this page."]);
    assert(!app.problems && app.overlay.hidden && !app.webView.hidden && [app windowOf:second.page] == second);
    // The same fault in the first window is its own.
    [app page:app.webView didNotLoad:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorTimedOut userInfo:nil]];
    assert(app.problems == 1 && app.sheets.count == 1);

    // A page that stands there: the name of the window follows it, the menu means it, and the first window keeps its own page.
    __block NSUInteger looks = app.looks;
    [second.page loadHTMLString:@"<title>Two</title>" baseURL:at(@"approvals")];
    until(^BOOL { return !second.page.loading && [second.title isEqual:@"Two"]; });
    assert(app.looks == looks);
    assert([app windowOf:app.webView] == app.window && ![app windowOf:[WKWebView new]] && ![app windowOf:nil]);
    assert(app.frontPage == second.page);
    [app openInBrowser:nil];
    assert([app.outside isEqual:@[@"http://127.0.0.1:1/console/approvals"]]);
    NSMenuItem *settings = line(@selector(openPage:));
    settings.representedObject = @"settings";
    [app openPage:settings];
    assert([asked(second.page) hasSuffix:@"/console/settings"] && [asked(app.webView) hasSuffix:@"/console/home"] && app.front == second);
    app.front = nil; // another program is in front
    assert(app.frontPage == app.webView);
    [app openPage:settings];
    assert([asked(app.webView) hasSuffix:@"/console/settings"]);
    run();

    // A link with Cmd opens a window, from each window. Without Cmd it stays, and a page of somebody else goes to the browser.
    WKNavigationActionPolicy (^press)(WKWebView *, NSURL *, NSEventModifierFlags, WKNavigationType) =
      ^WKNavigationActionPolicy(WKWebView *page, NSURL *url, NSEventModifierFlags keys, WKNavigationType type) {
      Click *frame = [Click new], *click = [Click new];
      frame.isMainFrame = YES;
      frame.request = [NSURLRequest requestWithURL:page.URL];
      click.sourceFrame = click.targetFrame = frame;
      click.request = [NSURLRequest requestWithURL:url];
      click.modifierFlags = keys;
      click.navigationType = type;
      __block WKNavigationActionPolicy policy = -1;
      [app webView:page decidePolicyForNavigationAction:(id)click decisionHandler:^(WKNavigationActionPolicy value) { policy = value; }];
      return policy;
    };
    const WKNavigationType link = WKNavigationTypeLinkActivated;
    assert(press(app.webView, at(@"evidence"), 0, link) == WKNavigationActionPolicyAllow && app.shown.count == 1);
    assert(press(app.webView, at(@"evidence"), NSEventModifierFlagCommand, link) == WKNavigationActionPolicyCancel && app.shown.count == 2);
    assert([asked(((AMCWindow *)app.shown[1]).page) hasSuffix:@"/console/evidence"]);
    [second.page loadHTMLString:@"" baseURL:at(@"approvals")];
    until(^BOOL { return !second.page.loading && [app isConsoleURL:second.page.URL]; });
    assert(press(second.page, at(@"home"), NSEventModifierFlagCommand, link) == WKNavigationActionPolicyCancel && app.shown.count == 3);
    // The Cmd key alone is no press on a link: a form, or the page itself.
    assert(press(second.page, at(@"home"), NSEventModifierFlagCommand, WKNavigationTypeOther) == WKNavigationActionPolicyAllow && app.shown.count == 3);
    [app.outside removeAllObjects];
    assert(press(second.page, [NSURL URLWithString:@"https://example.com/"], NSEventModifierFlagCommand, link) == WKNavigationActionPolicyCancel);
    assert([app.outside isEqual:@[@"https://example.com/"]] && app.shown.count == 3);

    // Eight more, and one place is free again after a window closed.
    while (AMCWindows.count < 8) [app newWindow:nil];
    [app newWindow:nil];
    assert(app.shown.count == 8 && [app.told isEqual:@[@"AMC opens up to eight more windows."]]);
    [second close];
    assert(AMCWindows.count == 7 && !second.page.UIDelegate && ![app windowOf:second.page]);
    [app newWindow:nil];
    assert(AMCWindows.count == 8 && app.told.count == 1);

    // All of them close before AMC stops, starts again, or goes to the demo, another folder or an account.
    void (^closes)(void (^)(void)) = ^(void (^step)(void)) {
      run();
      if (!AMCWindows.count) [app newWindow:nil];
      assert(AMCWindows.count);
      step();
      assert(!AMCWindows.count && app.allWindows.count == 1 && app.busy);
    };
    closes(^{ [app stopStudio:nil]; });
    for (NSString *mode in @[@"workspace", @"demo", @"account"]) closes(^{ [app start:mode]; });
    closes(^{ app.busy = YES; [app leaveFor:@"/tmp/another" info:@{}]; });
    app.startedStudio = YES; app.startedInstance = @"workspace:1";
    closes(^{ app.terminating = YES; app.busy = YES; [app showProgress:@"Stopping the local server"]; });

    // With a folder of the person the window says which one it is.
    for (NSString *folder in @[@"/shop", @""]) {
      app.terminating = app.busy = NO;
      app.folder = folder.length ? folder : nil;
      app.says = @{@"AMC_STUDIO_URL": @"http://127.0.0.1:1/console/", @"AMC_TITLE": folder.length ? @"shop" : @"Local workspace"};
      [app start:@"workspace"];
      assert([app.window.title hasSuffix:folder.length ? @"· shop" : @"· Local workspace"]);
      assert(app.window.titleVisibility == (folder.length ? NSWindowTitleVisible : NSWindowTitleHidden));
    }
  }
  puts("The windows are right");
  return 0;
}
