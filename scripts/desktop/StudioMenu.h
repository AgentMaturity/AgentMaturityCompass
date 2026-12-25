// The status item stays alive when the window closes. It holds no credentials.

// What the signed-in person chose about notices, from their account (accountChoices in menu.js). It wins over the ticks of this app,
// which count for a person without an account. The app only reads it: the settings page changes it.
static NSDictionary<NSString *, NSString *> *AMCAccountChoices;
static NSString *AMCAccountChoice(NSString *name) {
  NSString *kept = [AMCAccountChoices isKindOfClass:NSDictionary.class] ? AMCAccountChoices[name] : nil;
  return [kept isKindOfClass:NSString.class] ? kept : nil;
}

// The pages that a menu, a notice or a link may open: a fixed list, and one chat by its number.
static NSString * const AMCCheckPage = @"assets/desktop-check.html"; // the checker that comes with AMC (copy-build-assets.mjs)
static NSString * const AMCNoticeSettings = @"settings#messages.answer-ready";
static BOOL AMCKnownPage(NSString *page) {
  return [@[@"chat?chat=new", @"approvals", @"evidence", @"settings", AMCNoticeSettings, @"stop-all", AMCCheckPage] containsObject:page] || ([page isKindOfClass:NSString.class] &&
    [[NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"chat[?](agent=[a-z0-9][a-z0-9_-]{0,127}&)?chat=[a-zA-Z0-9_-]{8,128}"] evaluateWithObject:page]);
}

@implementation AMCStudioDelegate (DesktopMenu)
- (void)openAMC:(id)sender {
  [NSApp activateIgnoringOtherApps:YES];
  [self.window makeKeyAndOrderFront:nil];
}

// In the window in front.
- (void)openPage:(NSMenuItem *)sender {
  NSWindow *front = self.frontWindow;
  if (front == self.window) [self openAMC:nil];
  [self loadPage:sender.representedObject in:[self pageOf:front]];
}

- (void)loadPage:(NSString *)page { [self loadPage:page in:self.webView]; }
- (void)loadPage:(NSString *)page in:(WKWebView *)view {
  if (self.busy || ![self.mode isEqual:@"workspace"] || !self.studioURL || !AMCKnownPage(page)) return;
  NSURL *url = [NSURL URLWithString:page relativeToURL:[NSURL URLWithString:self.studioURL]];
  [view loadRequest:[NSURLRequest requestWithURL:url.absoluteURL]];
}

// Runs a function of menu.js in the open page, in a world of its own.
- (void)runScript:(NSString *)call with:(NSDictionary *)arguments done:(void (^)(id))done {
  if (![self.mode isEqual:@"workspace"] || self.busy || !self.overlay.hidden ||
      ![self isConsoleURL:self.webView.URL] || !self.menuScript.length) { done(nil); return; }
  NSString *origin = [NSString stringWithFormat:@"http://127.0.0.1:%@", self.webView.URL.port];
  NSMutableDictionary *all = [arguments mutableCopy];
  all[@"expected"] = origin;
  [self.webView callAsyncJavaScript:[self.menuScript stringByAppendingString:call] arguments:all
    inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld completionHandler:^(id value, NSError *error) {
      done(error ? nil : value);
    }];
}

- (void)runMenuScript:(NSString *)reason done:(void (^)(id))done {
  [self runScript:@"return desktopMenu(expected,why);" with:@{@"why":reason ?: NSNull.null} done:done];
}

- (void)stopAgents:(id)sender {
  [self openAMC:nil];
  if (self.window.attachedSheet || self.stoppingAgents) return;
  NSUInteger epoch = self.workspaceEpoch;
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"Stop every agent?";
  alert.informativeText = @"This stops new work that AMC controls in this workspace. Work already sent may finish. Give a reason for the record.";
  NSTextField *reason = [NSTextField textFieldWithString:@""];
  reason.frame = NSMakeRect(0,0,320,26);
  reason.placeholderString = @"Reason, without passwords or keys";
  reason.accessibilityLabel = @"Reason for stopping every agent";
  alert.accessoryView = reason;
  [alert addButtonWithTitle:@"Cancel"];
  [alert addButtonWithTitle:@"Stop every agent"];
  if ([alert runModal] != NSAlertSecondButtonReturn || epoch != self.workspaceEpoch) return;
  NSString *value = [reason.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
  if (!value.length || value.length > 500 || [value rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) {
    [self tell:@"Give a reason" detail:@"Use one line of up to 500 characters. Leave out passwords and keys."];
    return;
  }
  self.stoppingAgents = YES;
  [self runMenuScript:value done:^(id result) {
    self.stoppingAgents = NO;
    if (epoch != self.workspaceEpoch) return;
    [self refreshStatus];
    if ([result isEqual:@201]) return;
    if ([result isEqual:@403] || [result isEqual:@401])
      [self tell:@"AMC did not stop the agents" detail:@"Sign in as the owner of this workspace and try again."];
    else if ([result isEqual:@400])
      [self tell:@"AMC did not accept that reason" detail:@"Use one line of up to 500 characters. Leave out passwords and keys."];
    else [self tell:@"AMC could not confirm the stop" detail:@"Check what is running before you try again."];
  }];
}

- (void)renderStatus:(NSDictionary *)status {
  if (!self.statusItem) return;
  NSNumber *count = [status[@"count"] isKindOfClass:NSNumber.class] ? status[@"count"] : nil;
  NSNumber *working = [status[@"working"] isKindOfClass:NSNumber.class] ? status[@"working"] : nil;
  BOOL stopped = [status[@"stopped"] isEqual:@YES];
  // A chat without an account. Its page is the first one that such a person sees, so say it in their words.
  BOOL limited = status ? [status[@"limited"] isEqual:@YES] : self.accountItem && !self.accountItem.hidden;
  BOOL ready = self.studioURL && [self.mode isEqual:@"workspace"] && self.overlay.hidden && !self.busy;
  NSString *badge = count.integerValue > 0 ? count.stringValue : @"";
  NSArray *names = @[@"Nothing needs you",@"One thing needs you",@"Two things need you",@"Three things need you"];
  NSString *needs = !count ? @"Open AMC to check approvals" : count.unsignedIntegerValue < names.count ?
    names[count.unsignedIntegerValue] : [NSString stringWithFormat:@"%@ things need you",count];
  self.working = working;
  self.statusItem.button.title = badge;
  self.statusItem.button.accessibilityLabel = [@"AMC in the menu bar. " stringByAppendingString:needs];
  NSApp.dockTile.badgeLabel = badge;
  NSMenu *menu = [[NSMenu alloc] initWithTitle:@"AMC"];
  menu.autoenablesItems = NO;
  void (^page)(NSString *, NSString *) = ^(NSString *title, NSString *path) {
    NSMenuItem *item = [self addItem:title action:@selector(openPage:) key:@"" to:menu];
    item.representedObject = path;
    item.enabled = ready;
  };
  page(needs, @"approvals");
  for (NSString *row in status[@"rows"]) page(row, @"approvals");
  [menu addItem:NSMenuItem.separatorItem];
  NSString *summary = !working ? @"AMC could not check what is running" : working.integerValue == 0 ?
    @"No agent is working" : working.integerValue == 1 ? @"1 agent is working" :
    [NSString stringWithFormat:@"%@ agents are working",working];
  if (limited && working) summary = working.integerValue ? @"Your AI is answering" : @"Your AI is not answering now";
  if (stopped) summary = [@"Everything is stopped · " stringByAppendingString:summary];
  if (!ready) summary = [self.mode isEqual:@"demo"] ? @"Demo workspace" : self.heading.stringValue;
  [menu addItemWithTitle:summary action:nil keyEquivalent:@""].enabled = NO;
  if (self.keepsAwake) [menu addItemWithTitle:@"Keeping this Mac awake" action:nil keyEquivalent:@""].enabled = NO;
  self.stopLabel.hidden = !stopped;
  if (stopped) page(@"See what stopped", @"stop-all"); // who, when and why, and an owner opens work again there
  else [self addItem:limited ? @"Stop every agent (needs an account)" : @"Stop every agent" action:@selector(stopAgents:) key:@"" to:menu].enabled =
    ready && !limited && !self.stoppingAgents;
  [menu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Open AMC" action:@selector(openAMC:) key:@"" to:menu];
  page(@"New chat", @"chat?chat=new");
  [menu addItemWithTitle:@"Quit AMC" action:@selector(terminate:) keyEquivalent:@"q"].target = NSApp;
  self.statusItem.menu = menu;
}

- (void)clearStatus {
  self.workspaceEpoch++;
  self.poll++;
  if (!self.studioURL) { [self forgetNews]; [self noteWork:nil]; }
  [self renderStatus:nil];
}

- (void)refreshStatus {
  NSUInteger ticket = ++self.poll;
  self.pendingPoll = ticket;
  [self runMenuScript:nil done:^(id value) {
    if (ticket != self.poll) return;
    self.pendingPoll = 0;
    NSDictionary *status = [value isKindOfClass:NSDictionary.class] ? value : nil;
    [self notePerson:status[@"who"]];
    BOOL signedOut = status[@"signedOut"] != nil;
    if (signedOut) { [self noteSignedOut]; status = nil; }
    if (status || signedOut) AMCAccountChoices = status[@"chosen"]; // without an answer the last one counts
    [self noteWork:[status[@"busy"] isKindOfClass:NSNumber.class] ? status[@"busy"] : nil];
    [self renderStatus:status];
    [self lookForNews:status];
    if (status) [self openWaitingPage];
    [self giveFileToChecker];
  }];
  // A suspended web process cannot leave a stale number indefinitely.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    if (ticket == self.poll && self.pendingPoll == ticket) { self.poll++; self.pendingPoll = 0; [self noteWork:nil]; [self renderStatus:nil]; }
  });
}

// The number in the menu can be half a minute old, so count again before anything is stopped. No answer means unknown, and
// unknown counts as work.
- (void)countWorkThen:(void (^)(void))next {
  __block BOOL counted = NO;
  void (^finish)(id) = ^(id status) {
    if (counted) return;
    counted = YES;
    NSNumber *working = [status isKindOfClass:NSDictionary.class] ? status[@"working"] : nil;
    dispatch_async(dispatch_get_main_queue(), ^{
      self.working = [working isKindOfClass:NSNumber.class] ? working : nil;
      next();
    });
  };
  BOOL busy = self.busy;
  self.busy = NO; // no script runs while AMC is busy, and this one may
  [self runMenuScript:nil done:finish];
  self.busy = busy;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3*NSEC_PER_SEC), dispatch_get_main_queue(), ^{ finish(nil); });
}

- (void)installStatus {
  NSURL *script = [NSBundle.mainBundle URLForResource:@"menu" withExtension:@"js"];
  if (script) self.menuScript = [[NSString stringWithContentsOfURL:script encoding:NSUTF8StringEncoding error:nil] stringByAppendingString:@"\n"];
  self.statusItem = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  NSImage *needle = [NSImage imageNamed:@"NeedleTemplate"];
  needle.template = YES;
  self.statusItem.button.image = needle;
  self.statusItem.button.imagePosition = NSImageLeading;
  self.stopLabel = [NSTextField labelWithString:@"Everything is stopped"];
  self.stopLabel.textColor = NSColor.systemRedColor;
  self.stopLabel.translatesAutoresizingMaskIntoConstraints = NO;
  [self.window.contentView addSubview:self.stopLabel];
  NSLayoutGuide *layout = self.window.contentLayoutGuide;
  [NSLayoutConstraint activateConstraints:@[
    [self.stopLabel.centerXAnchor constraintEqualToAnchor:layout.centerXAnchor],
    [self.stopLabel.bottomAnchor constraintEqualToAnchor:layout.topAnchor constant:-8]
  ]];
  [self restoreView];
  [self renderStatus:nil];
  [self hearNotices];
  [self startClock];
  [self startQuickAsk];
  [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:NSWorkspaceDidWakeNotification
    object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
      [self lookAgainAfterSleep];
      [self clearStatus];
      [self refreshStatus];
    }];
}
@end
