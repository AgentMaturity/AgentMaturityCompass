// A notice of macOS when an answer is ready or an agent needs a yes. It never holds the words of a chat, and no button in it says yes.
#import <UserNotifications/UserNotifications.h>

static NSDictionary *AMCLastLook;    // what desktopNews (menu.js) saw last, nothing before the first look
static NSUInteger AMCLookNumber;     // an answer that belongs to an earlier workspace has an older number
static NSDate *AMCLookSince;         // a look is under way
static NSString *AMCWaitingPage;     // opens as soon as AMC runs and the person is signed in, within ten minutes
static NSString *AMCWaitingWords;    // go into the field of that page, a new chat (StudioQuickAsk.h)
static NSDate *AMCWaitingSince;
static NSString *AMCPerson;          // who was signed in at the last answer
static id<NSObject> AMCWork;         // tells macOS not to slow the app down
static NSActivityOptions AMCWorkKind;
static NSUInteger AMCBlindLooks;
static NSInteger AMCBusyChats;       // my chats that are being answered, at the last answer

// The clock ticks every 5 seconds. While AMC watches work or a page waits, it reads at each tick, else at each sixth.
static BOOL AMCReadAt(NSUInteger tick, BOOL quick, BOOL pending) { return tick % 6 == 0 || (quick && !pending); }

// What macOS has to know while an agent works. NSActivityUserInitiated also keeps the Mac awake. 0: nothing.
static NSActivityOptions AMCActivityFor(NSNumber *working, BOOL watches, BOOL awake) {
  if (working.integerValue < 1) return 0;
  return awake ? NSActivityUserInitiated : watches ? NSActivityUserInitiatedAllowingIdleSystemSleep : 0;
}

@interface AMCStudioDelegate (NoticeCenter) <UNUserNotificationCenterDelegate>
@end
@implementation AMCStudioDelegate (Notices)
// A program without an app around it ends here, so tests have a center of their own.
- (UNUserNotificationCenter *)noticeCenter { return UNUserNotificationCenter.currentNotificationCenter; }
- (void)hearNotices { self.noticeCenter.delegate = self; }
- (BOOL)inFront { return NSApp.active && self.frontWindow.visible && !self.frontWindow.miniaturized; }
- (BOOL)watches {
  NSString *news = AMCAccountChoice(@"messages.progress");
  return ![[self chosen:@"messages.answer-ready"] isEqual:@"never"] || [[self chosen:@"messages.needs-me"] isEqual:@"on"] || (news && ![news isEqual:@"never"]);
}

// macOS asks the person once, and only after a tick.
- (void)mayNotify:(void (^)(BOOL yes))done {
  [self.noticeCenter requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound completionHandler:^(BOOL yes, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{ done(yes); });
  }];
}

// The next look only remembers.
- (void)forgetNews {
  AMCLastLook = nil;
  AMCLookSince = nil;
  AMCLookNumber++;
}

// After sleep an answer that was on its way counts no more. The last look stays, so the next one tells what came meanwhile.
- (void)lookAgainAfterSleep {
  AMCLookSince = nil;
  AMCLookNumber++;
}

- (void)lookForNews:(NSDictionary *)status {
  if (!self.watches) { [self forgetNews]; return; }
  if (!status || (AMCLookSince && AMCLookSince.timeIntervalSinceNow > -20)) return;
  AMCLookSince = NSDate.date;
  NSUInteger number = ++AMCLookNumber;
  NSDictionary *want = @{@"ready": [self chosen:@"messages.answer-ready"], @"needs": @([[self chosen:@"messages.needs-me"] isEqual:@"on"]),
    @"names": @([[self chosen:@"messages.show-names"] isEqual:@"on"]), @"front": @(self.inFront),
    @"quiet": AMCAccountChoice(@"messages.quiet") ?: @"", @"progress": AMCAccountChoice(@"messages.progress") ?: @"never",
    @"at": self.frontPage.URL.absoluteString ?: @"", @"first": @(self.frontPage == self.webView)};
  [self runScript:@"return desktopNews(expected,status,before,want);"
    with:@{@"status": status, @"before": AMCLastLook ?: NSNull.null, @"want": want} done:^(id look) {
      if (number != AMCLookNumber) return;
      AMCLookSince = nil;
      if (![look isKindOfClass:NSDictionary.class]) return;
      // A request that has its answer leaves the list of macOS.
      NSMutableArray<NSString *> *over = [NSMutableArray array];
      for (NSString *asked in AMCLastLook[@"asked"]) if (![look[@"seen"][@"asked"] containsObject:asked]) [over addObject:[@"needs-" stringByAppendingString:asked]];
      if (over.count) [self.noticeCenter removeDeliveredNotificationsWithIdentifiers:over];
      AMCLastLook = look[@"seen"];
      for (NSDictionary *one in look[@"news"]) [self showNotice:one];
    }];
}

- (void)showNotice:(NSDictionary *)news {
  UNMutableNotificationContent *content = [UNMutableNotificationContent new];
  content.title = news[@"title"];
  content.body = news[@"text"];
  if ([AMCAccountChoice(@"messages.sound") isEqual:@"on"]) content.sound = UNNotificationSound.defaultSound;
  content.userInfo = @{@"page": news[@"page"], @"folder": self.folder ?: @""};
  // The same id takes the place of the older notice.
  [self.noticeCenter addNotificationRequest:[UNNotificationRequest requestWithIdentifier:news[@"id"] content:content trigger:nil] withCompletionHandler:nil];
}

// The choices were looked at before, so a notice also shows while AMC is in front.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center willPresentNotification:(UNNotification *)notice withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
  done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))done {
  NSDictionary *info = response.notification.request.content.userInfo;
  dispatch_async(dispatch_get_main_queue(), ^{ done(); [self openNotice:info]; });
}

// A press opens the chat or Approvals. In the demo or another folder that page is not there.
- (void)openNotice:(NSDictionary *)info {
  [self openAMC:nil];
  NSString *folder = info[@"folder"];
  if ([self.mode isEqual:@"demo"]) [self tell:@"The demo is open." detail:@"Choose Studio, Open My Workspace. Then open the chat there."];
  else if ([folder isEqual:self.folder ?: @""]) [self goTo:info[@"page"]];
  else [self tell:@"This notice belongs to another folder." detail:folder.length ?
    [NSString stringWithFormat:@"Choose File, Open Recent and open “%@”.", folder.lastPathComponent] : @"Choose File, My Workspace."];
}

static BOOL AMCStillWaits(void) { return AMCWaitingPage && AMCWaitingSince.timeIntervalSinceNow > -600; }

// Opens a page of the list now, or as soon as AMC runs and the person is signed in.
- (void)goTo:(NSString *)page { [self goTo:page words:nil]; }
- (void)goTo:(NSString *)page words:(NSString *)words {
  if (!AMCKnownPage(page) || self.terminating || [self.mode isEqual:@"demo"]) return;
  AMCWaitingPage = page;
  AMCWaitingWords = words;
  AMCFileToCheck = nil;
  AMCWaitingSince = NSDate.date;
  [self refreshStatus];
}
// What still waits belongs to the folder and the person from before.
- (void)forgetWaiting {
  AMCWaitingPage = AMCWaitingWords = nil;
  AMCFileToCheck = nil;
}
- (void)notePerson:(NSString *)who {
  if (![who isKindOfClass:NSString.class]) return;
  if (AMCPerson && ![AMCPerson isEqual:who]) [self forgetWaiting];
  AMCPerson = who;
}
// AMC answered with a person, so its pages are open.
- (void)openWaitingPage {
  if (!self.pageReady) return;
  if (!AMCWaitingPage) { [self putWaitingWords]; return; }
  BOOL fresh = AMCStillWaits();
  NSString *page = AMCWaitingPage;
  AMCWaitingPage = nil;
  if (fresh) [self loadPage:page];
  else [self forgetWaiting];
}

// A sign-in ends after eight hours. Say it once when that ends the watching of a chat. Whoever signs out in front of AMC knows it.
- (void)noteSignedOut {
  if (AMCBusyChats > 0 && self.watches && !self.inFront)
    [self showNotice:@{@"id": @"signed-out", @"page": @"", @"title": @"", @"text": @"AMC does not know who you are any more. Sign in, then it can tell you again."}];
  AMCBusyChats = 0;
}

// Two readings without an answer count as "nothing works".
- (void)noteWork:(NSNumber *)working {
  AMCBlindLooks = working ? 0 : AMCBlindLooks + 1;
  if (!working && AMCBlindLooks < 2 && self.studioURL) return;
  AMCBusyChats = working.integerValue;
  NSActivityOptions kind = AMCActivityFor(working, self.watches, [[self chosen:@"computer.keep-awake"] isEqual:@"on"]);
  if (kind == AMCWorkKind) return;
  if (AMCWork) [NSProcessInfo.processInfo endActivity:AMCWork];
  AMCWork = kind ? [NSProcessInfo.processInfo beginActivityWithOptions:kind reason:@"An agent of AMC works"] : nil;
  AMCWorkKind = kind;
}

- (BOOL)keepsAwake { return AMCWorkKind == NSActivityUserInitiated; }

// The reading at this moment is what the next one is compared with.
- (void)applicationDidResignActive:(NSNotification *)note { if (self.watches) [self refreshStatus]; }

- (void)startClock {
  __block NSUInteger tick = 0;
  [NSTimer scheduledTimerWithTimeInterval:5 repeats:YES block:^(NSTimer *timer) {
    if (AMCReadAt(++tick, AMCStillWaits() || (self.watches && AMCBusyChats > 0), self.pendingPoll != 0)) [self refreshStatus];
  }];
}
@end
