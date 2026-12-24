// More windows with pages of AMC, next to the first one. All of them share its sign-in and its delegate. The start panel, the menu bar
// and the red line stay with the first window. The others close before AMC stops, starts again or changes the workspace.
static const NSUInteger AMCMoreWindows = 8;

// One of the other windows. Its page is the only thing in it.
@interface AMCWindow : NSWindow
@property (strong) WKWebView *page;
@end
@implementation AMCWindow
@end
static NSMutableArray<AMCWindow *> *AMCWindows;

@implementation AMCStudioDelegate (Windows)
// Every window of AMC gets its look and its page here.
- (void)dressWindow:(NSWindow *)window {
  NSSize visible = NSScreen.mainScreen.visibleFrame.size;
  window.releasedWhenClosed = NO;
  window.titleVisibility = NSWindowTitleHidden;
  window.titlebarAppearsTransparent = YES;
  window.toolbarStyle = NSWindowToolbarStyleUnifiedCompact;
  window.toolbar = [[NSToolbar alloc] initWithIdentifier:@"AMC"];
  window.toolbar.showsBaselineSeparator = NO;
  window.backgroundColor = AMCGround();
  window.minSize = NSMakeSize(MIN(1024, visible.width), MIN(640, visible.height));
}

- (WKWebView *)putPageInto:(NSWindow *)window configuration:(WKWebViewConfiguration *)configuration {
  WKWebView *page = [[WKWebView alloc] initWithFrame:window.contentView.bounds configuration:configuration];
  page.navigationDelegate = self;
  page.UIDelegate = self;
  page.underPageBackgroundColor = AMCGround();
  page.translatesAutoresizingMaskIntoConstraints = NO;
  [window.contentView addSubview:page];
  // Native title strip owns dragging. Never cover a page control with the traffic lights.
  NSLayoutGuide *layout = window.contentLayoutGuide;
  [NSLayoutConstraint activateConstraints:@[
    [page.topAnchor constraintEqualToAnchor:layout.topAnchor],
    [page.leadingAnchor constraintEqualToAnchor:layout.leadingAnchor],
    [page.trailingAnchor constraintEqualToAnchor:layout.trailingAnchor],
    [page.bottomAnchor constraintEqualToAnchor:layout.bottomAnchor]
  ]];
  return page;
}

// Nil for a page that this app did not make.
- (NSWindow *)windowOf:(WKWebView *)page {
  if (page && page == self.webView) return self.window;
  for (AMCWindow *window in AMCWindows) if (page && window.page == page) return window;
  return nil;
}
- (NSArray<NSWindow *> *)allWindows { return [self.window ? @[self.window] : @[] arrayByAddingObjectsFromArray:AMCWindows ?: @[]]; }
- (WKWebView *)pageOf:(NSWindow *)window { return [window isKindOfClass:AMCWindow.class] ? ((AMCWindow *)window).page : self.webView; }

// The window that the menu means. While another program is in front, or a question that belongs to no window, it is the first one.
- (NSWindow *)mainWindow { return NSApp.mainWindow; }
- (NSWindow *)frontWindow {
  NSWindow *front = self.mainWindow;
  return [front isKindOfClass:AMCWindow.class] && [AMCWindows containsObject:(AMCWindow *)front] ? front : self.window;
}
- (WKWebView *)frontPage { return [self pageOf:self.frontWindow]; }

- (BOOL)mayOpenWindow { return self.studioURL && self.overlay.hidden && !self.busy && !self.terminating; }
- (void)newWindow:(id)sender {
  if (!self.mayOpenWindow) return;
  NSURL *start = [NSURL URLWithString:self.studioURL];
  [self openWindow:[self.mode isEqual:@"workspace"] ? [NSURL URLWithString:@"chat?chat=new" relativeToURL:start].absoluteURL : start];
}

- (void)openWindow:(NSURL *)url {
  if (!self.mayOpenWindow || ![self isConsoleURL:url]) return;
  if (AMCWindows.count >= AMCMoreWindows) { [self tell:@"AMC opens up to eight more windows." detail:@"Close one of them first."]; return; }
  NSWindow *front = self.frontWindow;
  AMCWindow *window = [[AMCWindow alloc] initWithContentRect:[front contentRectForFrameRect:front.frame] styleMask:
    NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView
    backing:NSBackingStoreBuffered defer:NO];
  [self dressWindow:window];
  // The same sign-in, the same rules for files and links.
  window.page = [self putPageInto:window configuration:self.webView.configuration];
  window.title = AMCAppName;
  [window bind:NSTitleBinding toObject:window.page withKeyPath:@"title" options:@{NSNullPlaceholderBindingOption: AMCAppName}];
  AMCWindows = AMCWindows ?: [NSMutableArray array];
  [AMCWindows addObject:window];
  [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowCloses:) name:NSWindowWillCloseNotification object:window];
  [self restoreView];
  [window cascadeTopLeftFromPoint:[front cascadeTopLeftFromPoint:NSZeroPoint]];
  [self showWindow:window];
  [window.page loadRequest:[NSURLRequest requestWithURL:url]];
}
- (void)showWindow:(NSWindow *)window { [window makeKeyAndOrderFront:nil]; } // tests show nothing

- (void)windowCloses:(NSNotification *)note {
  AMCWindow *window = note.object;
  [NSNotificationCenter.defaultCenter removeObserver:self name:NSWindowWillCloseNotification object:window];
  [window unbind:NSTitleBinding];
  [window.page stopLoading];
  window.page.navigationDelegate = nil;
  window.page.UIDelegate = nil;
  [AMCWindows removeObject:window];
}

// An open question counts as "No", and an open file window as "nothing chosen".
- (void)closeMoreWindows {
  for (AMCWindow *window in AMCWindows.copy) {
    if (window.attachedSheet) [window endSheet:window.attachedSheet returnCode:NSModalResponseCancel];
    [window close];
  }
}

// A page did not load in another window. The first window and its page stay as they are.
- (void)tellPageProblem:(WKWebView *)page url:(NSURL *)url {
  NSWindow *window = [self windowOf:page];
  if (!window || window.attachedSheet) return;
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"AMC could not open this page.";
  alert.informativeText = @"Try again, or close this window.";
  [alert addButtonWithTitle:@"Try Again"];
  [alert addButtonWithTitle:@"Close Window"];
  [self showSheet:alert on:window done:^(NSModalResponse choice) {
    // The sheet must be gone first. When AMC closed the window meanwhile, there is nothing to do.
    dispatch_async(dispatch_get_main_queue(), ^{
      if (![self windowOf:page]) return;
      if (choice == NSAlertFirstButtonReturn && [self isConsoleURL:url]) [page loadRequest:[NSURLRequest requestWithURL:url]];
      else if (choice == NSAlertSecondButtonReturn) [window close];
    });
  }];
}
@end
