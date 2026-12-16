// Exercise the production WKUIDelegate callback without showing a modal dialog in CI.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main

@interface FileRequest : NSObject
@property (copy) NSURL *URL;
@property BOOL isMainFrame, allowsMultipleSelection, allowsDirectories;
@end
@implementation FileRequest
@end

@interface TestApp : AMCStudioDelegate
@property BOOL received, check, multiple, cancel, navigate;
@end
@implementation TestApp
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple completion:(void (^)(NSArray<NSURL *> *))finish {
    self.check = check;
    self.multiple = multiple;
    self.received = YES;
    if (self.navigate) [(FileRequest *)(id)self.webView setURL:[NSURL URLWithString:self.studioURL]];
    finish(self.cancel ? nil : @[[NSURL fileURLWithPath:@"/tmp/example.json"]]);
}
@end

int main(void) {
  @autoreleasepool {
    TestApp *app = [TestApp new];
    if (![app respondsToSelector:@selector(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:)]) return 1;
    app.studioURL = @"http://127.0.0.1:3232/console/";
    FileRequest *request = [FileRequest new];
    request.isMainFrame = YES;
    request.allowsMultipleSelection = YES;
    app.webView = (id)request;
    BOOL (^accepts)(NSString *, BOOL) = ^BOOL(NSString *path, BOOL shouldOpen) {
      request.URL = [NSURL URLWithString:path relativeToURL:[NSURL URLWithString:app.studioURL]].absoluteURL;
      app.received = NO;
      __block NSInteger calls = 0;
      __block BOOL selected = NO;
      [app webView:(id)request runOpenPanelWithParameters:(id)request initiatedByFrame:(id)request
        completionHandler:^(NSArray<NSURL *> *urls) { calls++; selected = urls.count == 1; }];
      return calls == 1 && app.received == shouldOpen && selected == (shouldOpen && !app.cancel && !app.navigate);
    };
    NSString *checker = @"assets/desktop-check.html";
    if (!accepts(checker, YES) || !app.check || app.multiple) return 2;
    if (!accepts(@"native-tasks?agentId=test", YES) || app.check || !app.multiple) return 3;
    if (!accepts(@"home", NO) || !accepts(@"http://127.0.0.1:3233/console/assets/desktop-check.html", NO)) return 4;
    request.isMainFrame = NO;
    if (!accepts(checker, NO)) return 5;
    request.isMainFrame = YES;
    request.allowsDirectories = YES;
    if (!accepts(checker, NO)) return 6;
    request.allowsDirectories = NO;
    app.cancel = YES;
    if (!accepts(checker, YES)) return 7;
    app.cancel = NO;
    app.navigate = YES;
    if (!accepts(checker, YES)) return 8;
  }
  return 0;
}
