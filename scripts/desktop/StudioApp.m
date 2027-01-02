#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "StudioDownloads.h"
#import "StudioStart.h"
#import "StudioWindow.h"
#ifdef AMC_PREVIEW
#import <Security/Security.h>
// Check every sealed resource before the launcher, including its read-only info and stop paths.
static BOOL AMCVerifiedBundle(void) {
  SecStaticCodeRef app = NULL;
  if (SecStaticCodeCreateWithPath((__bridge CFURLRef)NSBundle.mainBundle.bundleURL, kSecCSDefaultFlags, &app) != errSecSuccess) return NO;
  OSStatus status = SecStaticCodeCheckValidity(app, kSecCSStrictValidate | kSecCSCheckNestedCode | kSecCSCheckAllArchitectures, NULL);
  CFRelease(app);
  return status == errSecSuccess;
}
#endif

// The window shows AMC, which launch-studio.sh starts. The script prints KEY=value lines (see its header);
// this app loads only a loopback console URL, and sets the owner session cookie it was handed as a session-only cookie.
#ifdef AMC_PREVIEW
static NSString * const AMCAppName = @"AMC Preview";
#else
static NSString * const AMCAppName = @"AMC";
#endif
static NSString * const AMCWebDataDigestKey = @"AMCWebDataPackageDigest";
static NSString * const AMCQuitChoiceKey = @"AMCQuitChoice"; // 0 ask, 1 stop AMC, 2 keep it running

@interface AMCStudioDelegate : NSObject <NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate>
@property (strong) NSWindow *window;
@property (strong) NSStatusItem *statusItem;
@property (strong) NSTextField *stopLabel;
@property (strong) NSMenuItem *accountItem;
@property (copy) NSString *menuScript;
@property (strong) NSNumber *working;
@property NSUInteger poll, pendingPoll, workspaceEpoch;
@property BOOL stoppingAgents;
@property (strong) WKWebView *webView;
@property (strong) AMCStartPanel *overlay;
@property (strong) NSTextField *heading;
@property (strong) NSTextField *statusLabel;
@property (strong) NSButton *retryButton;
@property (strong) NSView *logsButton; // Show Logs and Save a Report
@property (strong) NSTask *launcherTask; // the launcher run that starts or switches Studio, while it runs
@property (strong) NSMenuItem *switchItem;
@property (strong) NSMenu *recentMenu;
@property (copy) NSDictionary<NSString *, NSString *> *info;
@property (copy) NSString *folder; // a folder of the person, or nil for My Workspace
@property (copy) NSArray *leftPages; // pages of folders that were open before
@property (assign) BOOL folderStays; // a terminal started AMC in this folder, so it goes on when the app leaves
@property (copy) NSString *mode;
@property (copy) NSString *studioURL;
@property (assign) BOOL busy;
@property (assign) BOOL setupDone;
@property (assign) BOOL createNewWorkspace;
@property (copy) NSString *recorder;
@property (assign) BOOL startedStudio;
@property (copy) NSString *startedInstance;
@property (assign) BOOL retryStop;
@property (assign) BOOL terminating;
@property (assign) BOOL terminateReplied;
@end

@interface AMCStudioDelegate (DesktopMenu)
- (void)installStatus;
- (void)clearStatus;
- (void)refreshStatus;
- (void)countWorkThen:(void (^)(void))next;
- (void)openAMC:(id)sender;
- (void)loadPage:(NSString *)page;
- (void)runScript:(NSString *)call with:(NSDictionary *)arguments done:(void (^)(id))done;
@end
@interface AMCStudioDelegate (Choices) <WKScriptMessageHandlerWithReply>
- (void)hearChoices:(WKWebViewConfiguration *)configuration;
- (NSString *)chosen:(NSString *)name;
- (void)addChoicesTo:(NSMenu *)appMenu;
- (NSMenuItem *)addChoice:(NSString *)title name:(NSString *)name value:(NSString *)value to:(NSMenu *)menu;
@end
@interface AMCStudioDelegate (QuickAsk) <NSTextFieldDelegate>
- (NSString *)holdKey:(NSString *)key;
- (void)startQuickAsk;
- (void)askQuickly:(id)sender;
- (void)putWaitingWords;
@end
@interface AMCStudioDelegate (Notices)
- (void)hearNotices;
- (void)startClock;
- (void)forgetNews;
- (void)lookAgainAfterSleep;
- (void)lookForNews:(NSDictionary *)status;
- (void)noteWork:(NSNumber *)working;
- (void)noteSignedOut;
- (BOOL)keepsAwake;
- (void)openWaitingPage;
- (void)forgetWaiting;
- (void)notePerson:(NSString *)who;
- (void)goTo:(NSString *)page words:(NSString *)words;
- (void)mayNotify:(void (^)(BOOL yes))done;
@end
@interface AMCStudioDelegate (Windows)
- (void)dressWindow:(NSWindow *)window;
- (WKWebView *)putPageInto:(NSWindow *)window configuration:(WKWebViewConfiguration *)configuration;
- (NSWindow *)windowOf:(WKWebView *)page;
- (WKWebView *)pageOf:(NSWindow *)window;
- (NSArray<NSWindow *> *)allWindows;
- (NSWindow *)frontWindow;
- (WKWebView *)frontPage;
- (BOOL)mayOpenWindow;
- (void)openWindow:(NSURL *)url;
- (void)closeMoreWindows;
- (void)tellPageProblem:(WKWebView *)page url:(NSURL *)url;
@end
@interface AMCStudioDelegate (Report)
- (void)saveReport:(id)sender;
- (void)showTerminalLines:(id)sender;
@end
@interface AMCStudioDelegate (Files) <WKDownloadDelegate>
- (BOOL)isEvidenceURL:(NSURL *)url;
- (void)giveFileToChecker;
- (void)openCaseFiles:(NSArray<NSURL *> *)files;
@end

@interface AMCStudioDelegate (MainMenu) <NSMenuItemValidation>
- (NSUserDefaults *)choices;
- (BOOL)pageReady;
- (NSMenu *)mainMenu;
- (void)restoreView;
@end

@interface AMCStudioDelegate (PageDialogs) <WKScriptMessageHandler>
- (BOOL)mayShow:(WKFrameInfo *)frame from:(WKWebView *)webView;
- (void)showSheet:(NSAlert *)alert on:(NSWindow *)window done:(void (^)(NSModalResponse))done;
- (void)hearPrint:(WKWebViewConfiguration *)configuration;
@end

@interface AMCStudioDelegate (Folders)
- (void)readFolder;
- (void)addFoldersTo:(NSMenu *)menu;
- (BOOL)mayLeave:(NSString *)what;
- (BOOL)mayOpen:(NSString *)path info:(NSDictionary *)info;
- (void)openWorkspace:(id)sender;
@end

@implementation AMCStudioDelegate

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  // The packager's MACOS_MINIMUM. Finder refuses an older Mac by the same number; this covers every other way to start.
  NSString *needed = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"LSMinimumSystemVersion"];
  NSOperatingSystemVersion now = [[NSProcessInfo processInfo] operatingSystemVersion];
  NSString *current = [NSString stringWithFormat:@"%ld.%ld.%ld", (long)now.majorVersion, (long)now.minorVersion, (long)now.patchVersion];
  if (needed != nil && [current compare:needed options:NSNumericSearch] == NSOrderedAscending) {
    [NSApp activateIgnoringOtherApps:YES];
    [self tell:[NSString stringWithFormat:@"AMC needs macOS %@ or later", needed]
        detail:[NSString stringWithFormat:@"This Mac has macOS %@, which cannot show the pages of AMC. Update macOS, then open this app again.", current]];
    [NSApp terminate:nil];
    return;
  }
  NSApp.mainMenu = [self mainMenu];
  [self readFolder];
  [self buildWindow];
  [self installStatus];
  [NSApp activateIgnoringOtherApps:YES];
  [self showProgress:@"Checking AMC on this computer"];
  NSMutableDictionary<NSString *, NSString *> *info = [NSMutableDictionary dictionary];
  self.busy = YES;
  [self runLauncher:@"info" onLine:^(NSString *key, NSString *value) { info[key] = value; } done:^(int status) {
    self.busy = NO;
    if (status != 0) {
      [self showProblem:info[@"AMC_ERROR"] ?: @"AMC could not check this app. Open an intact copy." action:@"Retry"];
      return;
    }
    if (![self mayOpen:self.folder info:info]) { [self openWorkspace:nil]; return; }
    self.info = info;
    self.setupDone = [info[@"AMC_SETUP_DONE"] isEqualToString:@"1"];
    [self showFirstRun];
  }];
}

- (void)runLauncher:(NSString *)mode onLine:(void (^)(NSString *key, NSString *value))onLine done:(void (^)(int status))done {
  NSString *script = [[[NSBundle mainBundle] resourcePath] stringByAppendingPathComponent:@"launch-studio.sh"];
  NSMutableDictionary<NSString *, NSString *> *env = [[[NSProcessInfo processInfo] environment] mutableCopy];
#ifdef AMC_PREVIEW
  // Never inherit provider secrets, external command paths or trust overrides from another installation.
  env = [@{@"HOME": NSHomeDirectory(), @"PATH": @"/usr/bin:/bin:/usr/sbin:/sbin",
    @"USER": NSUserName(), @"TMPDIR": NSTemporaryDirectory(), @"LANG": @"en_US.UTF-8"} mutableCopy];
  if (self.createNewWorkspace && [mode isEqualToString:@"workspace"]) env[@"AMC_PREVIEW_NEW_WORKSPACE"] = @"1";
#endif
  env[@"AMC_TRACK_INSTANCE"] = @"1";
  env[@"AMC_APP_FOLDER"] = self.folder; // nil takes away what the app inherited
  [env removeObjectForKey:@"AMC_STOP_INSTANCE"];
  if (self.terminating && [mode isEqual:@"stop"] && self.startedInstance)
    env[@"AMC_STOP_INSTANCE"] = self.startedInstance;
  if ([[[NSBundle mainBundle] bundleIdentifier] hasSuffix:@".dev"] && env[@"AMC_STUDIO_SUPPORT_DIR"] == nil) {
    env[@"AMC_STUDIO_SUPPORT_DIR"] = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Agent Maturity Compass Dev"];
  }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @autoreleasepool {
#ifdef AMC_PREVIEW
      if (!AMCVerifiedBundle()) {
        dispatch_async(dispatch_get_main_queue(), ^{
          onLine(@"AMC_ERROR", @"AMC Preview has changed since it was built. Open an intact copy.");
          done(1);
        });
        return;
      }
#endif
      NSTask *task = [[NSTask alloc] init];
      NSPipe *pipe = [NSPipe pipe];
      task.executableURL = [NSURL fileURLWithPath:@"/bin/sh"];
      task.arguments = @[script, mode];
      task.environment = env;
      NSPipe *answer = [NSPipe pipe];
      task.standardInput = answer;
      task.standardOutput = pipe;
      BOOL starts = [mode isEqual:@"account"] || [mode isEqualToString:@"workspace"] || [mode isEqualToString:@"demo"] || [mode isEqual:@"leave"];
      __block BOOL launched = NO;
      dispatch_sync(dispatch_get_main_queue(), ^{
        if (starts && self.terminating) return;
        launched = [task launchAndReturnError:nil];
        if (starts && launched) self.launcherTask = task;
      });
      if (!launched) {
        dispatch_async(dispatch_get_main_queue(), ^{
          onLine(@"AMC_ERROR", @"Could not run the AMC launcher.");
          done(1);
        });
        return;
      }
      // Lines are read as they arrive, so progress shows while the script runs; reading to end of file first means a
      // full pipe can never stall the script.
      NSFileHandle *reader = pipe.fileHandleForReading;
      NSMutableData *buffer = [NSMutableData data];
      NSData *chunk;
      while ((chunk = [reader availableData]).length > 0) {
        [buffer appendData:chunk];
        [self drainLines:buffer into:^(NSString *key, NSString *value) {
          if ([key isEqual:@"AMC_UPDATE"]) AMCReviewUpdate(self.window, value, answer);
          else onLine(key, value);
        }];
      }
      [task waitUntilExit];
      int status = task.terminationStatus;
      dispatch_async(dispatch_get_main_queue(), ^{
        if (self.launcherTask == task) self.launcherTask = nil;
        done(status);
      });
    }
  });
}

- (void)drainLines:(NSMutableData *)buffer into:(void (^)(NSString *key, NSString *value))onLine {
  NSData *newline = [NSData dataWithBytes:"\n" length:1];
  NSRange end;
  while ((end = [buffer rangeOfData:newline options:0 range:NSMakeRange(0, buffer.length)]).location != NSNotFound) {
    NSString *line = [[NSString alloc] initWithData:[buffer subdataWithRange:NSMakeRange(0, end.location)] encoding:NSUTF8StringEncoding] ?: @"";
    [buffer replaceBytesInRange:NSMakeRange(0, end.location + 1) withBytes:NULL length:0];
    NSRange equals = [line rangeOfString:@"="];
    if (![line hasPrefix:@"AMC_"] || equals.location == NSNotFound) continue;
    NSString *key = [line substringToIndex:equals.location];
    NSString *value = [line substringFromIndex:equals.location + 1];
    dispatch_async(dispatch_get_main_queue(), ^{ onLine(key, value); });
  }
}

- (void)showFirstRun {
  self.createNewWorkspace = !self.setupDone;
  [self start:@"workspace"];
}

- (void)keepMyWork:(id)sender {
  if (self.terminating || self.accountItem.hidden || self.busy || self.window.attachedSheet || ![self.mode isEqual:@"workspace"] ||
      ![self isConsoleURL:self.webView.URL] || !self.overlay.hidden) return;
  [self openAMC:nil];
  NSUInteger epoch = self.workspaceEpoch;
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"Make an account?";
  alert.informativeText = @"AMC takes everybody who uses this computer account for one person. AMC will keep your chats, make you the owner and save your password in Keychain. Have your authenticator app ready and a private place for recovery codes.";
  [alert addButtonWithTitle:@"Not now"];
  [alert addButtonWithTitle:@"Make an account"];
  [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse choice) {
    if (choice == NSAlertSecondButtonReturn && epoch == self.workspaceEpoch) [self start:@"account"];
  }];
}

- (void)start:(NSString *)mode {
  if (self.busy || self.terminating) return;
  self.busy = YES;
  self.retryStop = NO;
  self.mode = [mode isEqual:@"account"] ? @"workspace" : mode;
  self.studioURL = nil;
  [self showProgress:[mode isEqualToString:@"demo"] ? @"Starting the demo workspace…" : @"Checking AMC on this computer"];
  NSMutableDictionary<NSString *, NSString *> *out = [NSMutableDictionary dictionary];
  [self runLauncher:mode onLine:^(NSString *key, NSString *value) {
    if ([key isEqualToString:@"AMC_STATUS"]) [self showProgress:value];
    else out[key] = value;
  } done:^(int status) {
    if (self.terminating) return;
    if (status == 42) { self.busy = NO; [NSApp terminate:nil]; return; }
    if (out[@"AMC_STARTED"]) {
      NSString *instance = out[@"AMC_INSTANCE"] ? [self.mode stringByAppendingFormat:@":%@",out[@"AMC_INSTANCE"]] : nil;
      self.startedStudio = instance && ([out[@"AMC_STARTED"] isEqual:@"1"] || [instance isEqual:self.startedInstance]);
      self.startedInstance = self.startedStudio ? instance : nil;
    }
    NSString *address = out[@"AMC_STUDIO_URL"];
    NSURL *chat = [mode isEqual:@"workspace"] ? AMCStartBase(address) : nil;
    NSURL *url = chat ?: [self consoleURL:address];
    if (chat && out[@"AMC_SESSION"]) url = nil;
    if (status != 0 || url == nil) {
      self.busy = NO;
      [self showProblem:out[@"AMC_ERROR"] ?: [NSString stringWithFormat:@"AMC could not start. Details are in %@.", [self logPath]] action:@"Retry"];
      return;
    }
    if ([mode isEqualToString:@"workspace"]) {
      self.recorder = out[@"AMC_RECORDER"];
      self.setupDone = YES;
      self.createNewWorkspace = NO;
    }
    self.accountItem.hidden = !chat;
    self.folderStays = out[@"AMC_STAYS"] != nil;
    self.studioURL = url.absoluteString;
    NSString *title = out[@"AMC_TITLE"];
    self.window.title = title.length > 0 ? [NSString stringWithFormat:@"%@ · %@", AMCAppName, title] : AMCAppName;
    self.window.titleVisibility = self.folder ? NSWindowTitleVisible : NSWindowTitleHidden; // with two projects, say which one this is
    self.switchItem.title = ![mode isEqualToString:@"demo"] ? @"Try the Demo" : self.folder ?
      [NSString stringWithFormat:@"Open “%@”", self.folder.lastPathComponent] : @"Open My Workspace";
    [self showProgress:@"Opening your workspace"];
    __weak AMCStudioDelegate *weakSelf = self;
    [self clearStaleWebData:out[@"AMC_PACKAGE_DIGEST"] then:^{
      [self forgetSessionCookieThen:^{
        [self setSessionCookie:out[@"AMC_SESSION"] forURL:url then:^{
          BOOL pairing = [out[@"AMC_SESSION"] hasPrefix:@"mfa1_"];
          NSString *page = pairing ? @"login" : @"";
          NSURL *startURL = page.length ? [NSURL URLWithString:page relativeToURL:url].absoluteURL : url;
          if (chat) startURL = [NSURL URLWithString:address];
          weakSelf.busy = NO;
          if (weakSelf.terminating) return;
          [weakSelf.webView loadRequest:[NSURLRequest requestWithURL:startURL]];
        }];
      }];
    }];
  }];
}

// Only the console on loopback, as the launcher prints it, is ever loaded.
- (NSURL *)consoleURL:(NSString *)text {
  NSPredicate *console = [NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"http://127[.]0[.]0[.]1:[0-9]{1,5}/(w/demo/)?console/"];
  NSURL *url = text != nil && [console evaluateWithObject:text] ? [NSURL URLWithString:text] : nil;
  return url.port.integerValue > 0 && url.port.integerValue <= 65535 ? url : nil;
}

- (void)retry:(id)sender {
  if (self.retryStop) [self stopStudio:sender];
  else if (self.mode == nil && !self.setupDone) [self showFirstRun];
  else [self start:self.mode ?: @"workspace"];
}

- (void)switchWorkspace:(id)sender {
  if (self.busy || self.terminating) return;
  if ([self.mode isEqualToString:@"demo"] || self.mode == nil) {
    [self showFirstRun];
    return;
  }
  self.busy = YES;
  [self countWorkThen:^{
    self.busy = NO;
    if (!self.terminating && [self mayLeave:@"Opening the demo"]) [self start:@"demo"];
  }];
}

- (void)stopStudio:(id)sender {
  if (self.busy || self.terminating) return;
  self.busy = YES;
  [self showProgress:@"Stopping the local server"];
  __block NSString *failure = nil;
  [self runLauncher:@"stop" onLine:^(NSString *key, NSString *value) {
    if ([key isEqualToString:@"AMC_ERROR"]) failure = value;
  } done:^(int status) {
    self.busy = NO;
    self.studioURL = nil;
    self.retryStop = status != 0;
    if (!self.retryStop) { self.startedStudio = NO; self.startedInstance = nil; }
    [self.webView loadHTMLString:@"" baseURL:nil];
    [self forgetSessionCookieThen:^{}];
    NSString *message = status == 0
      ? [NSString stringWithFormat:@"AMC is stopped. Your records stay in %@.", [self workspaceDir]]
      : (failure ?: @"AMC could not confirm that Studio stopped. Check the launcher log before starting again.");
    [self showProblem:message action:self.retryStop ? @"Retry Stop" : @"Start AMC"];
  }];
}


// A new AMC version: service workers and caches from the old one would serve old scripts under the new pages, so they go
// before the first load. Cookies and local storage stay.
- (void)clearStaleWebData:(NSString *)digest then:(void (^)(void))next {
  NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
  if (digest.length == 0 || [[defaults stringForKey:AMCWebDataDigestKey] isEqualToString:digest]) { next(); return; }
  NSSet<NSString *> *types = [NSSet setWithArray:@[WKWebsiteDataTypeServiceWorkerRegistrations, WKWebsiteDataTypeFetchCache,
    WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache]];
  [self.webView.configuration.websiteDataStore removeDataOfTypes:types modifiedSince:[NSDate distantPast] completionHandler:^{
    [defaults setObject:digest forKey:AMCWebDataDigestKey];
    next();
  }];
}

// A session cookie (no expiry): WebKit keeps it in memory only, and the launcher signs in again at the next start.
- (void)setSessionCookie:(NSString *)session forURL:(NSURL *)url then:(void (^)(void))next {
  NSPredicate *token = [NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"[A-Za-z0-9%._~-]{16,4096}"];
  NSHTTPCookie *cookie = session != nil && [token evaluateWithObject:session] ? [NSHTTPCookie cookieWithProperties:@{
    NSHTTPCookieName: ([session hasPrefix:@"mfa1_"] ? @"amc_owner_check" : @"amc_session"), NSHTTPCookieValue: session, NSHTTPCookieDomain: url.host, NSHTTPCookiePath: @"/",
    @"HttpOnly": @"TRUE", NSHTTPCookieSameSitePolicy: NSHTTPCookieSameSiteStrict }] : nil;
  if (cookie == nil) { next(); return; }
  [self.webView.configuration.websiteDataStore.httpCookieStore setCookie:cookie completionHandler:next];
}


// Cookies are not scoped to a port, so the owner session would go to any other program listening on this Mac's
// loopback. Only the exact origin the launcher printed is the console; another 127.0.0.1 port opens outside the app.
- (BOOL)isConsoleURL:(NSURL *)url {
  NSURL *studio = self.studioURL != nil ? [NSURL URLWithString:self.studioURL] : nil;
  return studio != nil && !url.user && !url.password && studio.port != nil && url.port != nil && [url.scheme isEqualToString:@"http"]
    && [url.host isEqualToString:@"127.0.0.1"] && [url.port isEqualToNumber:studio.port];
}

// The owner session leaves the window with the Studio it belongs to: on Stop AMC and before every start or switch.
- (void)forgetSessionCookieThen:(void (^)(void))next {
  WKHTTPCookieStore *store = self.webView.configuration.websiteDataStore.httpCookieStore;
  [store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
    dispatch_group_t group = dispatch_group_create();
    for (NSHTTPCookie *cookie in cookies) {
      if (![cookie.name hasPrefix:@"amc_session"] && ![cookie.name isEqualToString:@"amc_owner_check"]) continue;
      dispatch_group_enter(group);
      [store deleteCookie:cookie completionHandler:^{ dispatch_group_leave(group); }];
    }
    dispatch_group_notify(group, dispatch_get_main_queue(), next);
  }];
}

- (void)openOutside:(NSURL *)url {
  if (AMCBrowserLink(url)) [[NSWorkspace sharedWorkspace] openURL:url];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
  NSURL *url = action.request.URL;
  BOOL source = [self windowOf:webView] && action.sourceFrame.isMainFrame &&
    [self isConsoleURL:action.sourceFrame.request.URL] && [self isConsoleURL:webView.URL];
  BOOL link = AMCFollowLink(source, action.navigationType == WKNavigationTypeLinkActivated,
                            action.request.HTTPMethod, action.shouldPerformDownload);
  if ([self.mode isEqual:@"demo"] && [self.studioURL hasSuffix:@"/w/demo/console/"] &&
      [url.absoluteString isEqual:[self.studioURL stringByAppendingString:@"open-my-workspace"]]) {
    decisionHandler(WKNavigationActionPolicyCancel);
    if (link && action.targetFrame.isMainFrame && !self.window.attachedSheet && self.overlay.hidden) [self switchWorkspace:nil];
    return;
  }
  if (AMCAccountLink(url, [NSURL URLWithString:self.studioURL ?: @""])) {
    decisionHandler(WKNavigationActionPolicyCancel);
    if (link && action.targetFrame.isMainFrame) [self keepMyWork:nil];
    return;
  }
  if (action.shouldPerformDownload) {
    BOOL accepted = source && [self isEvidenceURL:url] && [action.request.HTTPMethod isEqual:@"GET"];
    decisionHandler(accepted ? WKNavigationActionPolicyDownload : WKNavigationActionPolicyCancel);
    return;
  }
  BOOL local = [self isConsoleURL:url], another = link && local && (!action.targetFrame || (action.modifierFlags & NSEventModifierFlagCommand));
  if (action.targetFrame && !another && (local || [url.absoluteString isEqual:@"about:blank"])) {
    decisionHandler(WKNavigationActionPolicyAllow);
    return;
  }
  decisionHandler(WKNavigationActionPolicyCancel);
  if (!link || (action.targetFrame && !action.targetFrame.isMainFrame)) return;
  if (another) [self openWindow:url];
  else if (local) [webView loadRequest:action.request];
  else [self openOutside:url];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
  NSURL *url = response.response.URL;
  BOOL local = [self isConsoleURL:url] || [url.absoluteString isEqual:@"about:blank"];
  decide([self windowOf:webView] && local && response.canShowMIMEType ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
  if (webView == self.webView) [self clearStatus];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
  if (webView == self.webView && [self isConsoleURL:webView.URL]) {
    self.webView.hidden = NO;
    self.overlay.hidden = YES;
    [self refreshStatus];
    self.window.backgroundColor = AMCGround();
  }
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self page:webView didNotLoad:error];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
  [self page:webView didNotLoad:error];
}

- (void)page:(WKWebView *)page didNotLoad:(NSError *)error {
  // A cancelled load (another one replaced it, or a link went to the browser) is not a failure.
  if (error.code == NSURLErrorCancelled || error.code == 102) return;
  if (page == self.webView) [self showProblem:@"AMC could not open this page. Try again." action:@"Retry"];
  else [self tellPageProblem:page url:error.userInfo[NSURLErrorFailingURLErrorKey]];
}

- (void)reload:(id)sender {
  if (self.busy || self.terminating) return;
  WKWebView *page = self.frontPage;
  if (self.studioURL == nil) [self retry:sender];
  else if ([self isConsoleURL:page.URL]) [page reload];
  else [page loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:self.studioURL]]];
}

- (void)openInBrowser:(id)sender {
  NSURL *here = self.frontPage.URL, *url = [self isConsoleURL:here] ? here : (self.studioURL ? [NSURL URLWithString:self.studioURL] : nil);
  if (url != nil && AMCBrowserLink(url)) [self openOutside:url];
  else [self tell:@"AMC is not running" detail:@"Start AMC first, then open the console in your browser."];
}

- (void)showLogs:(id)sender {
  NSString *log = [self logPath];
  if ([[NSFileManager defaultManager] fileExistsAtPath:log]) [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:log]];
  else [self tell:@"No log yet" detail:[NSString stringWithFormat:@"The launcher writes its log to %@ once AMC starts.", log]];
}

- (void)showRecorder:(id)sender {
  [self tell:@"Your recorder fingerprint" detail:self.recorder.length == 64
    ? [NSString stringWithFormat:@"%@\n\nKeep a copy outside this Mac. This identifies the key used for your workspace ledger. For a saved run, keep its separate run check code too.", self.recorder]
    : @"Open your own workspace to see the key that signs its records."];
}

- (void)showAbout:(id)sender {
  NSString *version = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"unknown";
  NSString *user = self.info[@"AMC_CONSOLE_USER"].length > 0 ? self.info[@"AMC_CONSOLE_USER"] : @"not created yet";
  [self tell:[NSString stringWithFormat:@"%@ %@", AMCAppName, version] detail:[NSString stringWithFormat:
    @"Node.js: %@\nAMC runtime: %@\nYour workspace: %@\nLauncher log: %@\nAccount when AMC opened: %@\n\nRendered with the macOS WebKit framework. No browser runtime is bundled.",
    self.info[@"AMC_NODE"] ?: @"not found", self.info[@"AMC_RUNTIME_DIR"] ?: @"unknown", [self workspaceDir], [self logPath], user]];
}

- (void)openHelp:(id)sender {
  [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:@"https://agentmaturity.co/docs/"]];
}

- (void)tell:(NSString *)message detail:(NSString *)detail {
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = message;
  alert.informativeText = detail;
  [alert runModal];
}

- (NSString *)logPath {
  return self.info[@"AMC_LOG_FILE"] ?: [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Logs/Agent Maturity Compass/studio-launcher.log"];
}

- (NSString *)workspaceDir {
  return self.info[@"AMC_WORKSPACE_DIR"] ?: [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Agent Maturity Compass/workspace"];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
  return NO;
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
  [self openAMC:nil];
  return YES;
}

- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  if (self.terminating) return NSTerminateLater;
  NSTask *starting = self.launcherTask;
  if (starting != nil && starting.isRunning) {
    // Quitting during a start: on SIGTERM the launcher stops what it began (npm and its children, a Studio it was
    // starting) and exits; the app quits when it has, or after 60 seconds at most.
    self.terminating = YES;
    [self showProgress:@"Stopping the app and its background work"];
    [starting terminate];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      [starting waitUntilExit];
      dispatch_async(dispatch_get_main_queue(), ^{ [self replyTerminate]; });
    });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [self replyTerminate]; });
    return NSTerminateLater;
  }
  if (!self.startedStudio || !self.startedInstance || [self.choices integerForKey:AMCQuitChoiceKey] == 2) return NSTerminateNow;
  self.terminating = YES;
  [self countWorkThen:^{ [self stopAndQuit]; }];
  return NSTerminateLater;
}

- (void)stopAndQuit {
  NSUserDefaults *defaults = self.choices;
  NSInteger choice = [defaults integerForKey:AMCQuitChoiceKey];
  if (AMCAskBeforeQuit(choice, self.working)) {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"Stop AMC when you quit?";
    alert.informativeText = self.working == nil
      ? @"AMC could not check what is running. Stopping the local server may interrupt work."
      : @"Stopping the local server may interrupt work. Your records stay on this Mac.";
    if (self.working.integerValue > 0) {
      NSString *activity = self.working.integerValue == 1 ? @"1 agent is working." :
        [NSString stringWithFormat:@"%@ agents are working.", self.working];
      alert.informativeText = [NSString stringWithFormat:@"%@ %@", activity, alert.informativeText];
    }
    NSString *stop = @"Stop AMC and Quit", *keep = @"Keep It Running and Quit";
    BOOL keepFirst = !self.working || self.working.integerValue > 0;
    [alert addButtonWithTitle:keepFirst ? keep : stop];
    [alert addButtonWithTitle:keepFirst ? stop : keep];
    [alert addButtonWithTitle:@"Cancel"];
    alert.showsSuppressionButton = YES;
    alert.suppressionButton.title = @"Do not ask again (change it in AMC, This Mac)";
    NSModalResponse response = [alert runModal];
    if (response == NSAlertThirdButtonReturn) { self.terminating = NO; [NSApp replyToApplicationShouldTerminate:NO]; return; }
    BOOL stopChosen = response == (keepFirst ? NSAlertSecondButtonReturn : NSAlertFirstButtonReturn);
    choice = stopChosen ? 1 : 2;
    if (alert.suppressionButton.state == NSControlStateValueOn) [defaults setInteger:choice forKey:AMCQuitChoiceKey];
  }
  if (choice == 2) { [self replyTerminate]; return; }
  [self showProgress:@"Stopping the local server"];
  [self runLauncher:@"stop" onLine:^(NSString *key, NSString *value) {} done:^(int status) {
    if (status == 0) { [self replyTerminate]; return; }
    self.terminating = NO;
    self.startedInstance = nil;
    self.startedStudio = NO;
    [NSApp replyToApplicationShouldTerminate:NO];
    [self openAMC:nil];
    [self showProblem:@"AMC could not confirm the stop. Check the running copy before trying again." action:@"Retry"];
  }];
}

- (void)replyTerminate {
  if (self.terminateReplied) return;
  self.terminateReplied = YES;
  [NSApp replyToApplicationShouldTerminate:YES];
}

- (void)buildWindow {
  NSSize visible = NSScreen.mainScreen.visibleFrame.size;
  NSRect frame = {NSZeroPoint, AMCFirstSize(visible)};
  self.window = [[NSWindow alloc] initWithContentRect:frame
                                            styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView)
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
  [self.window setTitle:AMCAppName];
  [self dressWindow:self.window];
  if (![self.window setFrameUsingName:@"AMCWorkspace"]) [self.window center];
  [self.window setFrameAutosaveName:@"AMCWorkspace"];

  WKWebViewConfiguration *configuration = [[WKWebViewConfiguration alloc] init];
  // Choose a text worksheet in this window. The download policy still checks every file independently.
  configuration.applicationNameForUserAgent = @"AMCStudio/1";
  configuration.preferences.javaScriptCanOpenWindowsAutomatically = NO;
  [self hearPrint:configuration];
  [self hearChoices:configuration];
  self.webView = [self putPageInto:self.window configuration:configuration];
  [[self.window contentView] addSubview:[self buildOverlay:[[self.window contentView] bounds]]];
  [self restoreView];
  [self.window makeKeyAndOrderFront:nil];
}

- (NSView *)buildOverlay:(NSRect)bounds {
  self.overlay = [[AMCStartPanel alloc] initWithFrame:bounds];
  self.overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.heading = [NSTextField labelWithString:@"Starting AMC"];
  self.heading.font = [NSFont systemFontOfSize:34 weight:NSFontWeightMedium];
  self.statusLabel = [NSTextField wrappingLabelWithString:@""];
  self.statusLabel.alignment = NSTextAlignmentCenter;
  self.statusLabel.selectable = YES;
  self.statusLabel.font = [NSFont systemFontOfSize:18];
  self.retryButton = [NSButton buttonWithTitle:@"Retry" target:self action:@selector(recover:)];
  self.logsButton = [NSStackView stackViewWithViews:@[[NSButton buttonWithTitle:@"Show Logs" target:self action:@selector(showLogs:)],
    [NSButton buttonWithTitle:@"Save a Report…" target:self action:@selector(saveReport:)]]];
  NSButton *quit = [NSButton buttonWithTitle:@"Quit" target:NSApp action:@selector(terminate:)];
  NSStackView *buttons = [NSStackView stackViewWithViews:@[self.retryButton, self.logsButton, quit]];
  for (NSView *view in @[self.heading, self.statusLabel, buttons]) {
    view.translatesAutoresizingMaskIntoConstraints = NO;
    [self.overlay addSubview:view];
    [view.centerXAnchor constraintEqualToAnchor:self.overlay.centerXAnchor].active = YES;
  }
  // Anchor the heading to the lower edge of the dial, independent of the current sentence.
  NSLayoutGuide *guide = [NSLayoutGuide new];
  [self.overlay addLayoutGuide:guide];
  NSLayoutConstraint *height = [guide.heightAnchor constraintEqualToAnchor:self.overlay.heightAnchor multiplier:.26];
  height.priority = NSLayoutPriorityDefaultHigh;
  [NSLayoutConstraint activateConstraints:@[
    [guide.topAnchor constraintEqualToAnchor:self.overlay.centerYAnchor constant:-88],
    height, [guide.heightAnchor constraintLessThanOrEqualToConstant:240],
    [self.heading.topAnchor constraintEqualToAnchor:guide.bottomAnchor constant:34],
    [self.statusLabel.topAnchor constraintEqualToAnchor:self.heading.bottomAnchor constant:10],
    [self.statusLabel.widthAnchor constraintEqualToConstant:760],
    [buttons.topAnchor constraintEqualToAnchor:self.statusLabel.bottomAnchor constant:18]
  ]];
  return self.overlay;
}

- (void)showProgress:(NSString *)text {
  [self closeMoreWindows]; // the sign-in changes, or AMC stops
  self.window.backgroundColor = AMCGround();
  self.overlay.hidden = NO;
  self.overlay.problem = NO;
  self.overlay.ticks = AMCTicks(text);
  self.overlay.needsDisplay = YES;
  self.heading.stringValue = [text hasPrefix:@"Stopping"] ? @"Stopping AMC" : @"Starting AMC";
  self.statusLabel.stringValue = text;
  self.webView.hidden = YES;
  self.retryButton.hidden = self.logsButton.hidden = YES;
  [self clearStatus];
  if (self.statusLabel) NSAccessibilityPostNotification(self.statusLabel, NSAccessibilityValueChangedNotification);
}

- (void)recover:(NSButton *)button {
  if ([button.title isEqual:@"Get AMC"]) [self openOutside:[NSURL URLWithString:@"https://agentmaturity.co/"]];
  else if ([button.title isEqual:@"Get Node.js"]) [self openOutside:[NSURL URLWithString:@"https://nodejs.org/"]];
  else if ([button.title isEqual:@"Open My Workspace"]) [self openWorkspace:button];
  else if ([button.title isEqual:@"Show Workspace"]) [NSWorkspace.sharedWorkspace openURL:[NSURL fileURLWithPath:self.workspaceDir]];
  else if ([button.title isEqual:@"Open Keychain Access"]) {
    NSURL *app = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@"com.apple.keychainaccess"];
    if (app) [NSWorkspace.sharedWorkspace openURL:app];
    else [self tell:@"Open Keychain Access" detail:@"Use Spotlight to find Keychain Access on this Mac."];
  } else [self retry:button];
}

- (void)showProblem:(NSString *)text action:(NSString *)actionTitle {
  self.window.backgroundColor = AMCGround();
  self.overlay.hidden = NO;
  self.overlay.problem = YES;
  self.overlay.ticks = 0;
  self.overlay.needsDisplay = YES;
  NSArray *problem = [actionTitle isEqual:@"Retry"] ? AMCProblem(text) : @[text, actionTitle];
  self.heading.stringValue = [actionTitle isEqual:@"Start AMC"] ? @"AMC is stopped" : @"AMC needs your help";
  self.statusLabel.stringValue = problem[0];
  self.retryButton.title = problem[1];
  self.retryButton.hidden = [problem[1] isEqual:@"Show Logs"] || [problem[1] isEqual:@"Quit AMC"];
  self.logsButton.hidden = [actionTitle isEqual:@"Start AMC"];
  [self clearStatus];
  if (self.statusLabel) NSAccessibilityPostNotification(self.statusLabel, NSAccessibilityValueChangedNotification);
}

- (NSMenuItem *)addItem:(NSString *)title action:(SEL)action key:(NSString *)key to:(NSMenu *)menu {
  NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:key];
  item.target = self;
  return item;
}

@end

#import "StudioMenu.h"
#import "StudioWindows.h"
#import "StudioFiles.h"
#import "StudioMainMenu.h"
#import "StudioFolders.h"
#import "StudioPageDialogs.h"
#import "StudioNotices.h"
#import "StudioQuickAsk.h"
#import "StudioLinks.h"
#import "StudioChoices.h"
#import "StudioReport.h"

int main(int argc, const char * argv[]) {
  @autoreleasepool {
    NSApplication *application = [NSApplication sharedApplication];
    [application setActivationPolicy:NSApplicationActivationPolicyRegular];
    AMCStudioDelegate *delegate = [[AMCStudioDelegate alloc] init];
    [application setDelegate:delegate];
    [application run];
  }
  return 0;
}
