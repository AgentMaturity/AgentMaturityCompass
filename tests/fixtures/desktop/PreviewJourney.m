// A private WKWebView runs the installed app's local pages. Replace the two
// modal panels with one temporary file. There is no account or user data here.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main

static void fail(NSString *step) {
  fprintf(stderr, "Desktop check failed at %s\n", step.UTF8String);
  exit(1);
}

@interface Journey : AMCStudioDelegate
@property (copy) NSString *script, *digits, *code;
@property (strong) NSURL *evidence;
@property BOOL picked, saved;
@end

@implementation Journey
- (void)openOutside:(NSURL *)url { fail(@"unexpected navigation"); }
- (void)showProblem:(NSString *)title action:(NSString *)action { fail(@"loading Studio"); }
- (void)tell:(NSString *)title detail:(NSString *)detail { fail(@"app notice"); }
- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
  suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))finish {
  if (![self isEvidenceURL:response.URL] || ![AMCBlobFilename(name) hasSuffix:@".json"] || self.evidence) fail(@"download");
  NSURL *dir = [NSURL fileURLWithPath:NSFileManager.defaultManager.currentDirectoryPath isDirectory:YES];
  self.evidence = [dir URLByAppendingPathComponent:@"check-this-run.json"];
  finish(self.evidence);
}
- (void)goToNextPage {
  [self.webView evaluateJavaScript:@"document.querySelector('[data-next-page]').click()" completionHandler:nil];
}
- (void)downloadDidFinish:(WKDownload *)download {
  self.saved = YES;
  if (self.code.length) [self goToNextPage];
}
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple completion:(void (^)(NSArray<NSURL *> *))finish {
  if (!check || multiple || !self.evidence) fail(@"file picker");
  self.picked = YES;
  finish(@[self.evidence]);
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
        // Login navigates immediately. The result waits for both the code and the completed file.
        if (!self.code.length || self.saved) [self goToNextPage];
      } else if (self.picked && [result[@"verified"] boolValue]) {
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
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    configuration.applicationNameForUserAgent = @"AMCStudio/1";
    app.webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1280, 820) configuration:configuration];
    app.webView.UIDelegate = app;
    app.webView.navigationDelegate = app;
    NSURL *start = [NSURL URLWithString:@"login?next=a4%3Ftry%3D1" relativeToURL:base].absoluteURL;
    WKWebView *view = app.webView;
    [app setSessionCookie:args[@"session"] forURL:base then:^{
      [view loadRequest:[NSURLRequest requestWithURL:start]];
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ fail(@"timeout"); });
    [NSApp run];
  }
  return 1;
}
