// A private WKWebView runs the installed app's local pages. Replace the two
// modal panels with files in the test profile. There is no user data here.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main

static void fail(NSString *step) {
  fprintf(stderr, "Desktop check failed at %s\n", step.UTF8String);
  exit(1);
}

@interface Journey : AMCStudioDelegate
@property (copy) NSString *script, *digits, *code;
@property (strong) NSURL *evidence, *reply, *checks, *inbox, *privateFile;
@property BOOL inboxMode, pairMode;
@property NSUInteger picked, saved;
@end

@implementation Journey
- (void)openOutside:(NSURL *)url { fail(@"unexpected navigation"); }
- (void)showProblem:(NSString *)title action:(NSString *)action { fail(@"loading Studio"); }
- (void)tell:(NSString *)title detail:(NSString *)detail { fail(@"app notice"); }
- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
  suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))finish {
  if (![self isEvidenceURL:response.URL] || !AMCBlobFilename(name)) fail(@"download");
  NSURL *dir = [NSURL fileURLWithPath:NSFileManager.defaultManager.currentDirectoryPath isDirectory:YES];
  if (self.pairMode && [name hasPrefix:@"AMC-private-"] && [name hasSuffix:@".json"] && self.saved < 2) {
    NSURL *url = [dir URLByAppendingPathComponent:self.saved ? @"draft-1.json" : @"draft-0.json"];
    if (self.saved) self.privateFile = url;
    else self.evidence = url;
    finish(url);
  } else if ([name hasPrefix:@"AMC-run-"] && [name hasSuffix:@".json"] && !self.evidence) {
    self.evidence = [dir URLByAppendingPathComponent:@"check-this-run.json"];
    finish(self.evidence);
  } else if (!self.inboxMode && [name hasPrefix:@"AMC-private-"] && [name hasSuffix:@".json"] && !self.privateFile) {
    self.privateFile = [dir URLByAppendingPathComponent:@"private-reply.json"];
    finish(self.privateFile);
  } else if (self.inboxMode && [name hasPrefix:@"AMC-inbox-"] && [name hasSuffix:@".json"] && !self.inbox) {
    self.inbox = [dir URLByAppendingPathComponent:@"inbox.json"];
    finish(self.inbox);
  } else if ([name hasPrefix:@"AMC-reply-"] && [name hasSuffix:@".txt"] && !self.reply) {
    self.reply = [dir URLByAppendingPathComponent:@"reply.txt"];
    finish(self.reply);
  } else if ([name hasPrefix:@"AMC-checks-"] && [name hasSuffix:@".json"] && !self.checks) {
    self.checks = [dir URLByAppendingPathComponent:@"checks.json"];
    finish(self.checks);
  } else {
    fail(@"unexpected file");
  }
}
- (void)goToNextPage {
  [self.webView evaluateJavaScript:@"document.querySelector('[data-next-page]').click()" completionHandler:nil];
}
- (void)downloadDidFinish:(WKDownload *)download {
  self.saved++;
  NSString *mark = [NSString stringWithFormat:@"document.documentElement.dataset.saved = '%lu'", (unsigned long)self.saved];
  [self.webView evaluateJavaScript:mark completionHandler:nil];
}
- (NSUInteger)fileCount {
  return self.inboxMode || self.pairMode ? 2 : 4;
}
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple on:(NSWindow *)window completion:(void (^)(NSArray<NSURL *> *))finish {
  if (!check || multiple || self.saved != self.fileCount || self.picked >= self.fileCount) fail(@"file picker");
  if (self.pairMode) {
    if (!self.evidence || !self.privateFile) fail(@"missing draft");
    finish(@[self.picked ? self.privateFile : self.evidence]);
    self.picked++;
    return;
  }
  if (!self.evidence || (self.inboxMode ? !self.inbox : !self.reply || !self.checks || !self.privateFile)) fail(@"expected files");
  NSArray *files = self.inboxMode ? @[self.evidence, self.inbox] : @[self.evidence, self.reply, self.checks, self.privateFile];
  finish(@[files[self.picked]]);
  self.picked++;
}
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
  if (![self isConsoleURL:view.URL]) fail(@"local address");
  NSDictionary *args = @{@"digits": self.digits ?: @"", @"code": self.code ?: @""};
  self.digits = nil;
  [view callAsyncJavaScript:self.script arguments:args inFrame:nil inContentWorld:WKContentWorld.pageWorld
    completionHandler:^(id result, NSError *error) {
      if (error || ![result isKindOfClass:NSDictionary.class]) fail(@"window script");
      if (result[@"error"]) fail(result[@"error"]);
      if (result[@"code"]) self.code = result[@"code"];
      if ([result[@"next"] boolValue]) {
        if (self.code.length && self.saved != self.fileCount) fail(@"files incomplete");
        [self goToNextPage];
      } else if (self.picked == self.fileCount && [result[@"verified"] boolValue]) {
        [self forgetSessionCookieThen:^{ exit(0); }];
      } else {
        fail(@"record verification");
      }
    }];
}
@end

int main(void) {
  @autoreleasepool {
    NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    NSDictionary *args = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
    [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
    [NSApp finishLaunching];
    __attribute__((objc_precise_lifetime)) Journey *app = [Journey new];
    NSURL *base = [app consoleURL:args[@"base"]];
    if (!base) fail(@"local Studio address");
    app.studioURL = base.absoluteString;
    app.digits = args[@"digits"];
    app.script = args[@"script"];
    app.inboxMode = [args[@"inbox"] boolValue];
    app.pairMode = [args[@"pair"] boolValue];
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    WKUserScript *catalog = [[WKUserScript alloc] initWithSource:args[@"catalog"]
      injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES];
    [configuration.userContentController addUserScript:catalog];
    configuration.applicationNameForUserAgent = @"AMCStudio/1";
    app.webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1280, 820) configuration:configuration];
    app.webView.UIDelegate = app;
    app.webView.navigationDelegate = app;
    NSURL *start = [NSURL URLWithString:@"login?next=a4%3Ftry%3D1" relativeToURL:base].absoluteURL;
    WKWebView *view = app.webView;
    [app setSessionCookie:args[@"session"] forURL:base then:^{
      [view loadRequest:[NSURLRequest requestWithURL:start]];
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (app.inboxMode ? 200 : 100) * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ fail(@"timeout"); });
    [NSApp run];
  }
  return 1;
}
