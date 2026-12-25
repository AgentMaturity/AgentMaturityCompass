// Builds the menu of the Mac app without a window, a page or a start of AMC.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface Place : NSObject
@property (copy) NSURL *URL;
@end
@implementation Place
+ (instancetype)at:(NSString *)text { Place *place = [Place new]; place.URL = [NSURL URLWithString:text]; return place; }
@end
@interface Page : Place
@property double pageZoom;
@property BOOL hidden;
@property (strong) Place *backItem, *forwardItem;
@property (copy) NSString *asked;
@property NSUInteger went;
@end
@implementation Page
- (id)backForwardList { return self; }
- (NSArray *)backList { return self.backItem ? @[self.backItem] : @[]; }
- (NSArray *)forwardList { return self.forwardItem ? @[self.forwardItem] : @[]; }
- (id)currentItem { return nil; }
- (void)goBack { self.went++; }
- (void)goForward { self.went++; }
- (void)loadRequest:(NSURLRequest *)request { self.asked = request.URL.absoluteString; }
@end
@interface Frame : NSObject
@property BOOL visible;
@property NSInteger level;
@property (strong) id attachedSheet, backgroundColor;
@end
@implementation Frame
- (BOOL)isVisible { return self.visible; }
- (void)makeKeyAndOrderFront:(id)sender { self.visible = YES; }
@end
// Stands in for the picture in the menu bar.
@interface StatusPicture : NSObject
@property (strong) NSMenu *menu;
@property (copy) NSString *title, *accessibilityLabel;
@end
@implementation StatusPicture
- (id)button { return self; }
@end
// Stands in for the preferences of the app, so that a test leaves nothing on the Mac.
@interface Choices : NSObject
@property (strong) NSMutableDictionary *kept;
@end
@implementation Choices
- (NSString *)stringForKey:(NSString *)key { return self.kept[key]; }
- (NSArray *)arrayForKey:(NSString *)key { return self.kept[key]; }
- (void)setObject:(id)value forKey:(NSString *)key { self.kept[key] = value; }
- (void)removeObjectForKey:(NSString *)key { [self.kept removeObjectForKey:key]; }
- (NSInteger)integerForKey:(NSString *)key { return [self.kept[key] integerValue]; }
- (BOOL)boolForKey:(NSString *)key { return [self.kept[key] boolValue]; }
- (void)setInteger:(NSInteger)value forKey:(NSString *)key { self.kept[key] = @(value); }
- (void)setBool:(BOOL)value forKey:(NSString *)key { self.kept[key] = @(value); }
@end
@interface TestApp : AMCStudioDelegate
@property (strong) Choices *store;
// What the launcher was asked and for which folder, its answers, the questions to the person, and which they refuse.
@property (strong) NSMutableArray<NSString *> *runs, *asked;
@property (strong) NSDictionary *answers;
@property (copy) NSString *refuse;
@property (strong) NSNumber *counted; // what the page answers when AMC counts the work again
@end
@implementation TestApp
- (SMAppService *)loginItem { return nil; }
- (void)runLauncher:(NSString *)mode onLine:(void (^)(NSString *, NSString *))onLine done:(void (^)(int))done {
  [self.runs addObject:[NSString stringWithFormat:@"%@ %@", mode, self.folder ?: @"-"]];
  NSMutableDictionary *answer = [self.answers[mode] mutableCopy];
  if (!self.folder) [answer removeObjectForKey:@"AMC_FOLDER_NEW"]; // My Workspace is never a new folder
  dispatch_async(dispatch_get_main_queue(), ^{
    for (NSString *key in answer) onLine(key, answer[key]);
    done(answer[@"AMC_ERROR"] ? 1 : 0);
  });
}
- (void)runMenuScript:(NSString *)reason done:(void (^)(id))done { done(self.busy || !self.counted ? nil : @{@"working": self.counted}); }
- (void)start:(NSString *)mode { [self.runs addObject:[NSString stringWithFormat:@"start %@ %@", mode, self.folder ?: @"-"]]; }
- (BOOL)ask:(NSString *)question detail:(NSString *)detail stay:(NSString *)stay go:(NSString *)go {
  [self.asked addObject:detail];
  return ![go isEqual:self.refuse];
}
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.asked addObject:detail]; }
- (NSUserDefaults *)choices { return (id)self.store; }
- (void)openAMC:(id)sender { [self.window makeKeyAndOrderFront:nil]; }
- (void)buildWindow {}
- (void)installStatus {}
@end

static void walk(NSMenu *menu, void (^see)(NSMenuItem *)) {
  for (NSMenuItem *item in menu.itemArray) {
    if (item.submenu) walk(item.submenu, see);
    else if (!item.separatorItem) see(item);
  }
}
static NSMenuItem *find(NSMenu *menu, NSString *title) {
  __block NSMenuItem *found = nil;
  walk(menu, ^(NSMenuItem *item) { if (!found && [item.title isEqual:title]) found = item; });
  assert(found);
  return found;
}

// What the picture in the menu bar says to a person with and without an account.
static void picture(TestApp *app) {
  StatusPicture *seen = [StatusPicture new];
  app.statusItem = (id)seen;
  BOOL (^says)(NSDictionary *, NSString *, NSString *, NSString *, BOOL) = ^BOOL(NSDictionary *status, NSString *first, NSString *second, NSString *stop, BOOL may) {
    [app renderStatus:status];
    NSArray<NSMenuItem *> *items = seen.menu.itemArray;
    if (![items[0].title isEqual:first] || ![items[2].title isEqual:second]) fprintf(stderr, "%s, %s\n", items[0].title.UTF8String, items[2].title.UTF8String);
    return [items[0].title isEqual:first] && [items[2].title isEqual:second] && [items[3].title isEqual:stop] && items[3].enabled == may;
  };
  NSString *all = @"Stop every agent", *needs = @"Stop every agent (needs an account)";
  app.accountItem.hidden = NO;
  assert(says(@{@"limited": @YES, @"count": @0, @"working": @1}, @"Nothing needs you", @"Your AI is answering", needs, NO));
  assert(says(@{@"limited": @YES, @"count": @0, @"working": @0}, @"Nothing needs you", @"Your AI is not answering now", needs, NO));
  assert(says(@{@"limited": @YES, @"count": NSNull.null, @"working": NSNull.null}, @"Open AMC to check approvals", @"AMC could not check what is running", needs, NO));
  assert(says(nil, @"Open AMC to check approvals", @"AMC could not check what is running", needs, NO));
  // The owner signed in on the page of a chat that began without an account.
  assert(says(@{@"count": @2, @"working": @1}, @"Two things need you", @"1 agent is working", all, YES));
  app.accountItem.hidden = YES;
  assert(says(nil, @"Open AMC to check approvals", @"AMC could not check what is running", all, YES));
  // After a stop the menu leads to the page that says who stopped the work and why, and where an owner opens it again.
  assert(says(@{@"count": @0, @"working": @0, @"stopped": @YES}, @"Nothing needs you", @"Everything is stopped · No agent is working", @"See what stopped", YES));
  assert([seen.menu.itemArray[3].representedObject isEqual:@"stop-all"] && AMCKnownPage(@"stop-all") && !app.stopLabel.hidden);
  app.statusItem = nil;
}

static void rest(TestApp *app) {
  for (int i = 0; app.busy && i < 200; i++) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  assert(!app.busy);
}
static NSString *go(TestApp *app, NSString *folder) {
  app.runs = [NSMutableArray array];
  app.asked = [NSMutableArray array];
  app.window = (id)[Frame new];
  [app enterFolder:folder];
  assert(app.window.visible); // also when the person had closed it
  rest(app);
  return [app.runs componentsJoinedByString:@", "];
}
static void running(TestApp *app, NSNumber *working) {
  app.mode = @"workspace";
  app.studioURL = @"http://127.0.0.1:3232/console/";
  app.overlay.hidden = YES;
  app.folderStays = NO;
  app.working = @0; // read half a minute ago
  app.counted = working;
}

// Going from folder to folder, without a launcher, a page or a real preference.
static void folders(TestApp *app, NSMenu *menu, Page *page) {
  char real[PATH_MAX];
  NSString *home = @(realpath(NSTemporaryDirectory().fileSystemRepresentation, real));
  NSString *one = [home stringByAppendingPathComponent:@"amc-menu-gone-1"], *two = [home stringByAppendingPathComponent:@"amc-menu-gone-2"];
  app.answers = @{};
  assert([find(menu, @"Open Folder…").keyEquivalent isEqual:@"o"] && ![app validateMenuItem:find(menu, @"Clear Menu")]);
  running(app, @0);
  assert([app validateMenuItem:find(menu, @"My Workspace")] && find(menu, @"My Workspace").state == NSControlStateValueOn);

  // The question about .amc comes only where AMC is new, and "Cancel" leaves everything as it was.
  app.answers = @{@"info": @{@"AMC_FOLDER_NEW": @"1", @"AMC_WORKSPACE_DIR": one}};
  app.refuse = @"Open";
  assert([go(app, one) isEqual:[@"info " stringByAppendingString:one]]);
  assert(!app.folder && !app.store.kept[AMCFolderKey] && app.studioURL && [app.asked isEqual:@[@"AMC keeps the records of this folder inside it, in a folder named .amc."]]);
  app.refuse = nil;
  page.backItem = [Place at:@"http://127.0.0.1:3232/console/chat?id=old"];
  assert([app canGo:(id)page.backItem]);
  // AMC stops in the old folder first. Only then the new one starts and is kept.
  assert([go(app, one) isEqual:([NSString stringWithFormat:@"info %@, leave -, start workspace %@", one, one])]);
  assert([app.folder isEqual:one] && [app.store.kept[AMCFolderKey] isEqual:one] && [app.workspaceDir isEqual:one]);
  running(app, @0);
  assert(![app canGo:(id)page.backItem]); // a chat of the folder before
  assert([app validateMenuItem:find(menu, @"My Workspace")] && find(menu, @"My Workspace").state == NSControlStateValueOff);
  assert([go(app, one) isEqual:@""]); // open already

  // Records that this Mac did not make bring another question, also when the app starts in that folder.
  running(app, @0);
  NSDictionary *strange = @{@"info": @{@"AMC_FOLDER_NEW": @"records"}};
  app.answers = strange;
  app.refuse = @"Open";
  assert([go(app, two) isEqual:[@"info " stringByAppendingString:two]] && [app.folder isEqual:one]);
  assert([app.asked.firstObject hasPrefix:@"This folder has records that this Mac did not make."] && app.asked.count == 1);
  assert(![app mayOpen:one info:strange[@"info"]] && [app mayOpen:one info:@{}]);
  app.refuse = nil;
  assert([app mayOpen:one info:strange[@"info"]]);

  // Running work is asked about first. Unknown counts as running, and an AMC of the terminal is not stopped.
  app.answers = @{};
  running(app, @1);
  app.refuse = @"Stop and Open";
  assert([go(app, two) isEqual:[@"info " stringByAppendingString:two]] && [app.folder isEqual:one]);
  assert([app.asked isEqual:@[@"1 agent is working in this folder. Opening another folder stops AMC here."]]);
  running(app, nil);
  assert([go(app, two) hasPrefix:@"info"] && [app.asked[0] hasPrefix:@"AMC could not check"]);
  app.runs = [NSMutableArray array];
  running(app, @2);
  [app switchWorkspace:nil];
  rest(app);
  assert(!app.runs.count && [app.asked.lastObject isEqual:@"2 agents are working in this folder. Opening the demo stops AMC here."]);
  app.refuse = nil;
  [app switchWorkspace:nil];
  rest(app);
  assert([app.runs isEqual:@[[@"start demo " stringByAppendingString:one]]]);
  app.folderStays = YES;
  assert([go(app, two) hasSuffix:two] && !app.asked.count && !app.folderStays);

  // A folder that the launcher refuses changes nothing. A stop that fails keeps the old folder.
  running(app, @0);
  app.answers = @{@"info": @{@"AMC_ERROR": @"This folder is not there any more."}};
  assert([go(app, one) isEqual:[@"info " stringByAppendingString:one]] && [app.asked isEqual:@[@"This folder is not there any more."]] && app.studioURL);
  app.answers = @{@"leave": @{@"AMC_ERROR": @"AMC Studio is still stopping."}};
  assert([go(app, nil) isEqual:([NSString stringWithFormat:@"info -, leave %@", two])] && [app.folder isEqual:two] && [app.store.kept[AMCFolderKey] isEqual:two]);

  // The last five, the newest first. The list opens them, and clearing it leaves the open folder alone.
  NSArray *kept = app.store.kept[AMCRecentKey];
  assert([kept isEqual:(@[two, one])]);
  assert([find(menu, two.stringByAbbreviatingWithTildeInPath).representedObject isEqual:two]);
  assert([AMCRecent(@[@"/a", @"/b", @"/c", @"/d", @"/e"], @"/c") isEqual:(@[@"/c", @"/a", @"/b", @"/d", @"/e"])]);
  assert([AMCRecent(@[@"/a", @"/b", @"/c", @"/d", @"/e", @3, @"no path"], @"/f") isEqual:(@[@"/f", @"/a", @"/b", @"/c", @"/d"])]);
  assert([app validateMenuItem:find(menu, @"Clear Menu")]);
  [app clearRecent:nil];
  assert(app.recentMenu.numberOfItems == 1 && [app.folder isEqual:two]);
  app.folder = nil;
  [app readFolder];
  assert([app.folder isEqual:two]);

  // The way out of a folder that is gone.
  app.answers = @{};
  app.studioURL = nil;
  app.retryButton = [NSButton buttonWithTitle:@"" target:nil action:nil];
  [app showProblem:@"This folder is not there any more. Open another one with File, Open Folder." action:@"Retry"];
  assert([app.retryButton.title isEqual:@"Open My Workspace"]);
  app.runs = [NSMutableArray array];
  [app recover:app.retryButton];
  rest(app);
  assert([app.runs.lastObject isEqual:@"start workspace -"] && !app.folder && !app.store.kept[AMCFolderKey]);

  // Quitting while AMC leaves a folder does not leave a dead window behind.
  running(app, @0);
  app.runs = [NSMutableArray array];
  [app enterFolder:one];
  app.terminating = YES;
  rest(app);
  app.terminating = NO;
  assert(app.runs.count == 1 && !app.folder);

  // Quitting counts again too: with "Always Stop" nothing is asked while no agent works.
  app.startedStudio = YES;
  app.startedInstance = @"workspace:1:now";
  [app.store setInteger:1 forKey:AMCQuitChoiceKey];
  app.working = @3;
  app.terminateReplied = YES; // nobody quits this test
  app.runs = [NSMutableArray array];
  assert([app applicationShouldTerminate:NSApp] == NSTerminateLater && !app.runs.count && app.terminating);
  for (int i = 0; !app.runs.count && i < 200; i++) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  assert([app.runs isEqual:@[@"stop -"]] && [app.working isEqual:@0]);
  app.terminating = NO;
  [app.store setInteger:2 forKey:AMCQuitChoiceKey];
  assert([app applicationShouldTerminate:NSApp] == NSTerminateNow);

  // The app starts in the folder from the last time. Somebody else's records can stand there now.
  app.refuse = @"Open";
  app.store.kept[AMCFolderKey] = one;
  app.studioURL = nil;
  app.answers = strange;
  app.runs = [NSMutableArray array];
  [app applicationDidFinishLaunching:[NSNotification notificationWithName:@"start" object:nil]];
  for (int i = 0; ![app.runs.lastObject hasPrefix:@"start"] && i < 200; i++) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.01]];
  assert(![app.runs containsObject:[@"start workspace " stringByAppendingString:one]] && !app.folder);
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    app.store = [Choices new];
    app.store.kept = [NSMutableDictionary dictionary];
    NSMenu *menu = [app mainMenu];
    NSMutableSet *keys = [NSMutableSet set];
    walk(menu, ^(NSMenuItem *item) {
      if (!item.keyEquivalent.length) return;
      NSEventModifierFlags flags = item.keyEquivalentModifierMask;
      if (![item.keyEquivalent isEqual:item.keyEquivalent.lowercaseString]) flags |= NSEventModifierFlagShift;
      NSString *key = [NSString stringWithFormat:@"%lu %@", (unsigned long)flags, item.keyEquivalent.lowercaseString];
      if ([keys containsObject:key]) fprintf(stderr, "Two items take the key of %s\n", item.title.UTF8String);
      assert(![keys containsObject:key]);
      [keys addObject:key];
      // Finding words in a chat belongs to the page.
      assert(!([item.keyEquivalent.lowercaseString isEqual:@"f"] && !(flags & NSEventModifierFlagControl)));
      assert(!([item.keyEquivalent.lowercaseString isEqual:@"k"]));
    });
    // A line without an action is the heading of the choices below it.
    NSSet *headings = [NSSet setWithArray:@[@"When an answer is ready", @"When I quit"]];
    walk(menu, ^(NSMenuItem *item) {
      assert(item.action ? !item.target || [item.target respondsToSelector:item.action] : [headings containsObject:item.title]);
    });
    assert([find(menu, @"New Chat").representedObject isEqual:@"chat?chat=new"]);
    assert([find(menu, @"New Window").keyEquivalent isEqual:@"N"]);
    assert([find(menu, @"New Chat").keyEquivalent isEqual:@"n"] && [find(menu, @"Settings…").keyEquivalent isEqual:@","]);

    // While AMC starts, nothing that needs a page can be pressed.
    Page *page = [Page new];
    Frame *window = [Frame new];
    page.pageZoom = 1;
    app.webView = (id)page;
    app.window = (id)window;
    app.overlay = (id)[AMCStartPanel new];
    app.stopLabel = (id)[NSView new];
    app.stopLabel.hidden = YES;
    app.busy = YES;
    NSArray *needs = @[@"New Chat", @"Settings…", @"Back", @"Forward", @"Bigger", @"Smaller", @"Open in Browser", @"Print…", @"Reload", @"Stop AMC", @"Try the Demo"];
    for (NSString *title in needs) assert(![app validateMenuItem:find(menu, title)]);
    assert(![app validateMenuItem:find(menu, @"New Window")]);
    for (NSMenuItem *item in [app applicationDockMenu:NSApp].itemArray) assert(!item.enabled);

    app.busy = NO;
    app.mode = @"workspace";
    app.studioURL = @"http://127.0.0.1:3232/console/";
    app.overlay.hidden = YES;
    window.visible = YES;
    page.URL = [NSURL URLWithString:@"http://127.0.0.1:3232/console/home"];
    for (NSString *title in @[@"New Chat", @"Settings…", @"Bigger", @"Smaller", @"Open in Browser", @"Print…", @"Reload", @"Stop AMC"])
      assert([app validateMenuItem:find(menu, title)]);
    for (NSMenuItem *item in [app applicationDockMenu:NSApp].itemArray) assert(item.enabled);
    window.attachedSheet = app;
    for (NSString *title in needs) assert(![app validateMenuItem:find(menu, title)]);
    assert([app validateMenuItem:find(menu, @"New Window")]); // an open question holds up its own window only
    window.attachedSheet = nil;

    // Without an account nobody can stop every agent. In the demo the pages of the workspace are not there.
    app.accountItem.hidden = NO;
    assert(![app applicationDockMenu:NSApp].itemArray[2].enabled && [app applicationDockMenu:NSApp].itemArray[0].enabled);
    app.accountItem.hidden = YES;
    app.mode = @"demo";
    assert(![app validateMenuItem:find(menu, @"New Chat")]);
    app.mode = @"workspace";

    // Only the fixed list of pages.
    [app openPage:find(menu, @"New Chat")];
    assert([page.asked isEqual:@"http://127.0.0.1:3232/console/chat?chat=new"]);
    [app openPage:find(menu, @"Settings…")];
    assert([page.asked isEqual:@"http://127.0.0.1:3232/console/settings"]);
    page.asked = nil;
    for (NSString *other in @[@"users", @"chat", @"https://example.com/", @"chat?chat=new&x=1", @"../",
        @"chat?chat=short", @"chat?chat=12345678/../users", @"chat?chat=12345678&start=1", @"chat?agent=A&chat=12345678"]) {
      NSMenuItem *item = [NSMenuItem new];
      item.representedObject = other;
      [app openPage:item];
      assert(!page.asked);
    }

    [app loadPage:@"chat?agent=drafts&chat=12345678-abcd"];
    assert([page.asked isEqual:@"http://127.0.0.1:3232/console/chat?agent=drafts&chat=12345678-abcd"]);

    // Back leads only to a page of the workspace that is open.
    NSMenuItem *back = find(menu, @"Back"), *forward = find(menu, @"Forward");
    assert(![app validateMenuItem:back] && ![app validateMenuItem:forward]);
    page.backItem = page.forwardItem = [Place at:@"http://127.0.0.1:3232/console/chat"];
    assert([app validateMenuItem:back] && [app validateMenuItem:forward]);
    [app pageBack:nil];
    [app pageForward:nil];
    assert(page.went == 2);
    for (NSString *other in @[@"about:blank", @"http://127.0.0.1:3232/w/demo/console/home", @"http://127.0.0.1:3233/console/chat", @"https://example.com/console/"]) {
      page.backItem = page.forwardItem = [Place at:other];
      assert(![app validateMenuItem:back] && ![app validateMenuItem:forward]);
      [app pageBack:nil];
      [app pageForward:nil];
    }
    assert(page.went == 2);

    // The size stays between 75 and 200 percent and comes back.
    for (int i = 0; i < 20; i++) [app resizePage:find(menu, @"Bigger")];
    assert(page.pageZoom == 2 && ![app validateMenuItem:find(menu, @"Bigger")]);
    page.pageZoom = 1;
    [app restoreView];
    assert(page.pageZoom == 2);
    for (int i = 0; i < 20; i++) [app resizePage:find(menu, @"Smaller")];
    assert(page.pageZoom == .75 && ![app validateMenuItem:find(menu, @"Smaller")]);
    [app resizePage:find(menu, @"Actual Size")];
    assert(page.pageZoom == 1);
    [app.store setInteger:9000 forKey:AMCPageSizeKey];
    [app restoreView];
    assert(page.pageZoom == 2);

    NSMenuItem *top = find(menu, @"Keep on Top");
    [app pressChoice:top];
    assert([app validateMenuItem:top] && top.state == NSControlStateValueOn && window.level == NSFloatingWindowLevel);
    [app pressChoice:top];
    assert([app validateMenuItem:top] && top.state == NSControlStateValueOff && window.level == NSNormalWindowLevel);
    picture(app);
    folders(app, menu, page);
  }
  puts("The menu is right");
  return 0;
}
