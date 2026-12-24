// Exercise the production WKUIDelegate callback without showing a modal dialog in CI.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main

@interface FileRequest : NSObject
@property (copy) NSURL *URL;
@property BOOL isMainFrame, allowsMultipleSelection, allowsDirectories;
@property (weak) id webView; // of a download
@end
@implementation FileRequest
@end

@interface TestApp : AMCStudioDelegate
@property BOOL received, check, multiple, cancel;
@property (copy) NSString *leaveFor; // where the page is when the person has chosen
@property NSUInteger refused;
@property (weak) id askedOn, refusedFrom;
@end
@implementation TestApp
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple on:(NSWindow *)window completion:(void (^)(NSArray<NSURL *> *))finish {
    self.check = check;
    self.multiple = multiple;
    self.received = YES;
    self.askedOn = window;
    if (self.leaveFor) [(FileRequest *)(id)self.webView setURL:[NSURL URLWithString:self.leaveFor relativeToURL:[NSURL URLWithString:self.studioURL]].absoluteURL];
    finish(self.cancel ? nil : @[[NSURL fileURLWithPath:@"/tmp/example.json"]]);
}
- (void)refuseFileFrom:(WKWebView *)page { self.refused++; self.refusedFrom = page; }
@end

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    app.window = [NSWindow new];
    if (![app respondsToSelector:@selector(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:)]) return 1;
    app.studioURL = @"http://127.0.0.1:3232/console/";
    FileRequest *request = [FileRequest new];
    request.isMainFrame = YES;
    request.allowsMultipleSelection = YES;
    app.webView = (id)request;
    __block BOOL keeps = YES; // the chosen files reach the page
    BOOL (^accepts)(NSString *, BOOL) = ^BOOL(NSString *path, BOOL shouldOpen) {
      request.URL = [NSURL URLWithString:path relativeToURL:[NSURL URLWithString:app.studioURL]].absoluteURL;
      app.received = NO;
      __block NSInteger calls = 0;
      __block BOOL selected = NO;
      [app webView:(id)request runOpenPanelWithParameters:(id)request initiatedByFrame:(id)request
        completionHandler:^(NSArray<NSURL *> *urls) { calls++; selected = urls.count == 1; }];
      return calls == 1 && app.received == shouldOpen && selected == (shouldOpen && !app.cancel && keeps);
    };
    NSString *checker = @"assets/desktop-check.html";
    if (!accepts(checker, YES) || !app.check || app.multiple) return 2;
    if (!accepts(@"native-tasks?agentId=test", YES) || app.check || !app.multiple) return 3;
    for (NSString *page in @[@"chat", @"chat?chat=new", @"experiments", @"home"])
      if (!accepts(page, YES) || app.check || !app.multiple) return 4;
    for (NSString *page in @[@"http://127.0.0.1:3233/console/chat", @"http://127.0.0.1:3233/console/assets/desktop-check.html",
                             @"https://example.com/console/chat"]) if (!accepts(page, NO)) return 9;
    request.isMainFrame = NO;
    if (!accepts(checker, NO) || !accepts(@"chat", NO)) return 5;
    request.isMainFrame = YES;
    request.allowsDirectories = YES;
    if (!accepts(checker, NO) || !accepts(@"chat", NO)) return 6;
    request.allowsDirectories = NO;
    app.cancel = YES;
    if (!accepts(checker, YES)) return 7;
    app.cancel = NO;
    // The chat gets its own address while the person chooses. Another page or another program gets nothing.
    app.leaveFor = @"chat?chat=0123456789abcdef";
    if (!accepts(@"chat?chat=new", YES)) return 8;
    keeps = NO;
    for (NSString *page in @[@"", @"approvals", @"http://127.0.0.1:3233/console/chat"]) {
      app.leaveFor = page;
      if (!accepts(@"chat", YES)) return 10;
    }
    // A name that AMC does not save is answered in words, and only when the file comes from AMC's own page.
    __block NSUInteger answered = 0;
    BOOL (^turnsAway)(NSString *, NSString *) = ^BOOL(NSString *from, NSString *name) {
      NSURLResponse *response = [[NSURLResponse alloc] initWithURL:[NSURL URLWithString:from] MIMEType:nil expectedContentLength:0 textEncodingName:nil];
      answered = 0;
      app.refused = 0;
      request.webView = request;
      request.URL = [NSURL URLWithString:@"chat" relativeToURL:[NSURL URLWithString:app.studioURL]].absoluteURL;
      [app download:(id)request decideDestinationUsingResponse:response suggestedFilename:name
        completionHandler:^(NSURL *target) { answered += target ? 9 : 1; }];
      return answered == 1;
    };
    if (!turnsAway(@"blob:http://127.0.0.1:3232/abc", @"page.html") || app.refused != 1) return 11;
    if (!turnsAway(@"blob:http://127.0.0.1:3233/abc", @"page.html") || app.refused != 0) return 12;
    // Another window of AMC works in the same way, with the question on that window. A view that AMC did not make gets nothing.
    app.leaveFor = nil;
    keeps = YES;
    if (!accepts(@"chat", YES) || app.askedOn != app.window) return 13;
    app.webView = (id)[FileRequest new];
    if (accepts(@"chat", YES) || app.received || turnsAway(@"blob:http://127.0.0.1:3232/abc", @"page.html") != YES || app.refused != 0) return 14;
    AMCWindow *second = [AMCWindow new];
    second.page = (id)request;
    AMCWindows = [@[second] mutableCopy];
    if (!accepts(@"chat", YES) || app.askedOn != second) return 15;
    if (!turnsAway(@"blob:http://127.0.0.1:3232/abc", @"page.html") || app.refused != 1 || app.refusedFrom != request) return 16;
  }
  return 0;
}
