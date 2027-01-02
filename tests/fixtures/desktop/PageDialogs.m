// Runs a page in a real WebKit view of the Mac app. Nothing is shown: the sheets are answered here and the paper is a file.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface Frame : NSObject
@property BOOL visible;
@property (strong) id attachedSheet;
@end
@implementation Frame
- (BOOL)isVisible { return self.visible; }
@end
@interface TestApp : AMCStudioDelegate
@property (strong) NSMutableArray<NSString *> *shown;
@property NSModalResponse answer;
@property NSUInteger printed;
@property BOOL loaded;
@end
@implementation TestApp
- (void)showSheet:(NSAlert *)alert on:(NSWindow *)window done:(void (^)(NSModalResponse))done {
  [self.shown addObject:[[@[alert.messageText] arrayByAddingObjectsFromArray:[alert.buttons valueForKey:@"title"]] componentsJoinedByString:@"|"]];
  done(self.answer);
}
- (void)print:(WKWebView *)page { self.printed++; }
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation { self.loaded = YES; }
@end

static void until(BOOL (^ready)(void)) {
  for (int i = 0; !ready() && i < 1500; i++) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  assert(ready());
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    Frame *window = [Frame new];
    window.visible = YES;
    app.window = (id)window;
    app.studioURL = @"http://127.0.0.1:3232/console/";
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    [app hearPrint:configuration];
    app.webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 900, 700) configuration:configuration];
    app.webView.UIDelegate = app;
    app.webView.navigationDelegate = app;
    void (^open)(NSString *) = ^(NSString *address) {
      app.loaded = NO;
      [app.webView loadHTMLString:@"<p>Words of the answer</p><iframe></iframe>"
        baseURL:[NSURL URLWithString:address]];
      until(^BOOL { return app.loaded; });
    };
    id (^run)(NSString *) = ^id(NSString *script) {
      __block BOOL done = NO;
      __block id value = nil;
      [app.webView evaluateJavaScript:script completionHandler:^(id result, NSError *error) { assert(!error); value = result; done = YES; }];
      until(^BOOL { return done; });
      return value;
    };

    app.shown = [NSMutableArray array];
    open(@"http://127.0.0.1:3232/console/chat");
    app.answer = NSAlertSecondButtonReturn;
    // A frame inside the page asks nobody and gets "No".
    assert([run(@"document.querySelector('iframe').contentWindow.confirm('inner')") isEqual:@NO] && !app.shown.count);
    assert([run(@"confirm('Are you sure?')") isEqual:@YES] && [app.shown isEqual:@[@"Are you sure?|No|Yes"]]);
    app.answer = NSAlertFirstButtonReturn;
    assert([run(@"confirm('Are you sure?')") isEqual:@NO] && app.shown.count == 2);
    assert([run(@"alert('Signed out.'), 1") isEqual:@1] && [app.shown.lastObject isEqual:@"Signed out.|OK"]);
    run(@"print(), 1");
    until(^BOOL { return app.printed == 1; });

    // One sheet at a time, and nothing below a hidden window or while AMC quits.
    app.answer = NSAlertSecondButtonReturn;
    NSUInteger shown = app.shown.count;
    window.attachedSheet = app;
    assert([run(@"confirm('x')") isEqual:@NO] && [run(@"alert('x'), print(), 1") isEqual:@1]);
    window.attachedSheet = nil;
    window.visible = NO;
    assert([run(@"confirm('x')") isEqual:@NO]);
    window.visible = YES;
    app.terminating = YES;
    assert([run(@"confirm('x')") isEqual:@NO]);
    app.terminating = NO;
    // AMC runs at another address now, so this page belongs to somebody else.
    app.studioURL = @"http://127.0.0.1:3233/console/";
    assert([run(@"confirm('x')") isEqual:@NO] && [run(@"alert('x'), print(), 1") isEqual:@1]);
    [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.2]];
    assert(app.shown.count == shown && app.printed == 1);

    app.studioURL = @"http://127.0.0.1:3232/console/";

    // The words reach the paper. With a path as argument they are printed into that file.
    NSPrintOperation *print = [app printOperationOf:app.webView];
    assert(NSEqualRects(print.view.frame, app.webView.bounds));
    if (argc > 1) {
      NSWindow *real = [[NSWindow alloc] initWithContentRect:app.webView.frame styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
      [real.contentView addSubview:app.webView];
      print.showsPrintPanel = print.showsProgressPanel = NO;
      NSURL *paper = [NSURL fileURLWithPath:@(argv[1])];
      print.printInfo.jobDisposition = NSPrintSaveJob;
      print.printInfo.dictionary[NSPrintJobSavingURL] = paper;
      [print runOperationModalForWindow:real delegate:nil didRunSelector:NULL contextInfo:NULL];
      until(^BOOL {
        NSData *data = [NSData dataWithContentsOfURL:paper], *end = [@"%%EOF" dataUsingEncoding:NSASCIIStringEncoding];
        return data && [data rangeOfData:end options:NSDataSearchBackwards range:NSMakeRange(0, data.length)].location != NSNotFound;
      });
    }
  }
  puts("The dialogs are right");
  return 0;
}
