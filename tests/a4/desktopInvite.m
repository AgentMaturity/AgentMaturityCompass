// Native Mac test host. No account, output, screenshots or cookies from the user's desktop.
#define AMC_PREVIEW 1
#define main AMCStudioMain
#import "../../scripts/desktop/StudioApp.m"
#undef main

static void failStep(NSString *step) {
  fprintf(stderr, "Desktop invitation check stopped at %s\n", step.UTF8String);
  exit(1);
}

@interface AMCInviteFixture : AMCStudioDelegate
@property(copy) NSString *check;
@end

@implementation AMCInviteFixture
- (void)openOutside:(NSURL *)url { failStep(@"unexpected navigation"); }
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
  if (![self isConsoleURL:view.URL]) failStep(@"workspace address");
  [view callAsyncJavaScript:self.check arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
    completionHandler:^(id value, NSError *error) {
      // Report only a fixed test step. Invitation pages contain one-time passwords.
      if (error || ![value isKindOfClass:NSNumber.class]) failStep(@"running the invitation form");
      if ([value integerValue] != 0) failStep([value stringValue]);
      [self forgetSessionCookieThen:^{ exit(0); }];
    }];
}
@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSData *data = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
    NSDictionary *input = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    NSURL *url = [NSURL URLWithString:input[@"url"]];
    if (![url.host isEqualToString:@"127.0.0.1"] || ![url.scheme isEqualToString:@"http"] ||
        ![url.path isEqualToString:@"/console/a4Project"] || !url.port) failStep(@"test input");
    NSApplication *app = NSApplication.sharedApplication;
    [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
    [app finishLaunching];
    __attribute__((objc_precise_lifetime)) AMCInviteFixture *fixture = [AMCInviteFixture new];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.applicationNameForUserAgent = @"AMCStudio/1";
    fixture.webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1280, 820) configuration:config];
    fixture.webView.navigationDelegate = fixture;
    fixture.webView.UIDelegate = fixture;
    fixture.studioURL = url.absoluteString;
    fixture.check = input[@"check"];
    __weak AMCInviteFixture *window = fixture;
    [fixture setSessionCookie:input[@"session"] forURL:url then:^{
      [window.webView loadRequest:[NSURLRequest requestWithURL:url]];
    }];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ failStep(@"timeout"); });
    [app run];
  }
  return 1;
}
