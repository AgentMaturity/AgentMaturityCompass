// The notices of the Mac app without macOS: the center, the page and the preferences are stand-ins, so nobody is asked and nothing is shown.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>
#import <objc/runtime.h>

@interface Center : NSObject
@property BOOL allows;
@property NSUInteger asked;
@property (strong) NSMutableArray<UNNotificationRequest *> *shown;
@property (strong) NSArray<NSString *> *taken;
@property (strong) id delegate;
@end
@implementation Center
- (void)requestAuthorizationWithOptions:(UNAuthorizationOptions)options completionHandler:(void (^)(BOOL, NSError *))done { self.asked++; done(self.allows, nil); }
- (void)addNotificationRequest:(UNNotificationRequest *)request withCompletionHandler:(void (^)(NSError *))done { [self.shown addObject:request]; }
- (void)removeDeliveredNotificationsWithIdentifiers:(NSArray<NSString *> *)names { self.taken = names; }
@end
@interface Page : NSObject
@property (copy) NSURL *URL;
@property BOOL hidden;
@property double pageZoom;
@property (copy) NSString *asked;
@property (strong) id status, look; // what the two functions of menu.js answer
@property (strong) NSDictionary *given;
@property (copy) void (^later)(void);
@property BOOL slow;
@end
@implementation Page
- (void)loadRequest:(NSURLRequest *)request { self.asked = request.URL.absoluteString; }
- (void)callAsyncJavaScript:(NSString *)script arguments:(NSDictionary *)arguments inFrame:(id)frame inContentWorld:(WKContentWorld *)world completionHandler:(void (^)(id, NSError *))done {
  assert(world == WKContentWorld.defaultClientWorld);
  if ([script containsString:@"desktopMenu("]) { done(self.status, nil); return; }
  assert([script containsString:@"desktopNews("]);
  self.given = arguments;
  id look = self.look;
  if (self.slow) self.later = ^{ done(look, nil); };
  else done(look, nil);
}
@end
@interface Frame : NSObject
@property BOOL visible;
@property (strong) id attachedSheet, backgroundColor;
@property NSWindowLevel level;
@end
@implementation Frame
- (BOOL)isVisible { return self.visible; }
- (BOOL)isMiniaturized { return NO; }
- (void)makeKeyAndOrderFront:(id)sender {}
@end
// Stands in for the picture in the menu bar.
@interface StatusPicture : NSObject
@property (strong) NSMenu *menu;
@property (copy) NSString *title, *accessibilityLabel;
@property (strong) id image;
@property NSCellImagePosition imagePosition;
@property BOOL visible;
@end
@implementation StatusPicture
- (id)button { return self; }
- (id)statusItemWithLength:(CGFloat)length { return self; }
@end
// The menu bar of this Mac gets no picture from a test.
@implementation NSStatusBar (Test)
+ (id)noBar { return [StatusPicture new]; }
@end
// What macOS hands over when somebody presses a notice.
@interface Press : NSObject
@property (strong) UNNotificationRequest *request;
@end
@implementation Press
- (id)notification { return self; }
@end
@interface Choices : NSObject
@property (strong) NSMutableDictionary *kept;
@end
@implementation Choices
- (NSString *)stringForKey:(NSString *)key { return self.kept[key]; }
- (void)setObject:(id)value forKey:(NSString *)key { self.kept[key] = value; }
- (NSInteger)integerForKey:(NSString *)key { return [self.kept[key] integerValue]; }
- (BOOL)boolForKey:(NSString *)key { return [self.kept[key] boolValue]; }
- (NSArray *)arrayForKey:(NSString *)key { return self.kept[key]; }
@end
@interface TestApp : AMCStudioDelegate
@property (strong) Choices *store;
@property (strong) Center *center;
@property (strong) NSMutableArray<NSString *> *told;
@property UInt32 key;
@property BOOL front;
@end
@implementation TestApp
- (BOOL)inFront { return self.front; }
- (BOOL)takeKey:(UInt32)modifiers { self.key = modifiers; return YES; }
- (NSUserDefaults *)choices { return (id)self.store; }
- (SMAppService *)loginItem { return nil; }
- (UNUserNotificationCenter *)noticeCenter { return (id)self.center; }
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.told addObject:detail]; }
- (void)openAMC:(id)sender {}
@end

static NSMenuItem *find(NSMenu *menu, NSString *title) {
  for (NSMenuItem *item in menu.itemArray) {
    if ([item.title isEqual:title] && !item.submenu) return item;
    NSMenuItem *inside = item.submenu ? find(item.submenu, title) : nil;
    if (inside) return inside;
  }
  return nil;
}
static void turn(void) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]]; }

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    app.store = [Choices new];
    app.store.kept = [NSMutableDictionary dictionary];
    app.center = [Center new];
    app.center.shown = [NSMutableArray array];
    app.told = [NSMutableArray array];
    NSMenu *menu = [app mainMenu];
    Page *page = [Page new];
    Frame *window = [Frame new];
    window.visible = YES;
    page.URL = [NSURL URLWithString:@"http://127.0.0.1:3232/console/home"];
    app.webView = (id)page;
    app.window = (id)window;
    app.menuScript = @"// menu.js\n";
    app.overlay = (id)[AMCStartPanel new];
    app.overlay.hidden = YES;
    app.statusItem = (id)[StatusPicture new];
    app.heading = [NSTextField labelWithString:@"Starting AMC"];
    app.mode = @"workspace";
    app.studioURL = @"http://127.0.0.1:3232/console/";
    BOOL (^ticked)(NSString *) = ^BOOL(NSString *title) { NSMenuItem *item = find(menu, title); assert(item && [app validateMenuItem:item]); return item.state == NSControlStateValueOn; };
    void (^press)(NSString *) = ^(NSString *title) { [app pressChoice:find(menu, title)]; turn(); };
    NSString *away = @"Tell Me While I Am Away", *needs = @"Tell Me When an Agent Needs Me", *names = @"Show the Name of the Chat";

    // Before a tick AMC asks macOS nothing and compares nothing.
    page.status = @{@"working": @1, @"busy": @1, @"who": @"owner"};
    page.look = @{@"seen": @{@"who": @"owner"}, @"news": @[]};
    [app refreshStatus];
    assert(!app.watches && !page.given && !app.center.asked && !AMCWork);
    assert(ticked(@"Do Not Tell Me") && !ticked(away) && !ticked(needs) && !ticked(names));
    press(names);
    assert(ticked(names) && !app.center.asked);
    press(names);
    assert(!ticked(names));

    // macOS says no: nothing changes, and the words say where to allow it.
    press(away);
    assert(app.center.asked == 1 && ticked(@"Do Not Tell Me") && [app.told.lastObject containsString:@"System Settings, Notifications"]);
    app.center.allows = YES;
    press(away);
    press(needs);
    assert(app.center.asked == 3 && ticked(away) && ticked(needs) && !ticked(@"Do Not Tell Me") && app.told.count == 1);
    __block NSString *problem = nil;
    for (NSArray *odd in @[@[@"messages.answer-ready", @"loud"], @[@"messages.other", @"on"], @[@"AMCFolder", @"/"]]) {
      NSDictionary *before = [app.store.kept copy];
      [app choose:odd[1] for:odd[0] done:^(NSString *why) { problem = why; }];
      assert(problem && [app.store.kept isEqual:before]);
      problem = nil;
    }

    // The first look has nothing to compare with. The next one gets what the first one saw, and its news are shown.
    [app refreshStatus];
    assert([page.given[@"before"] isEqual:NSNull.null] && [page.given[@"status"] isEqual:page.status]);
    assert([page.given[@"want"] isEqual:(@{@"ready": @"away", @"needs": @YES, @"names": @NO, @"front": @NO,
      @"quiet": @"", @"progress": @"never", @"at": @"http://127.0.0.1:3232/console/home", @"first": @YES})]);
    assert(AMCWork && AMCWorkKind == NSActivityUserInitiatedAllowingIdleSystemSleep);
    page.look = @{@"seen": @{@"who": @"owner"}, @"news": @[@{@"id": @"chat-one-1", @"page": @"chat?chat=chat-one-1", @"title": @"", @"text": @"Your answer is ready."}]};
    [app refreshStatus];
    assert([page.given[@"before"] isEqual:(@{@"who": @"owner"})] && app.center.shown.count == 1);
    UNNotificationRequest *notice = app.center.shown[0];
    assert([notice.identifier isEqual:@"chat-one-1"] && [notice.content.body isEqual:@"Your answer is ready."] && !notice.content.title.length);
    assert(!notice.trigger && !notice.content.categoryIdentifier.length); // at once, and without a button

    // A request that has its answer leaves the list of macOS. One that still waits stays there.
    page.look = @{@"seen": @{@"who": @"owner", @"asked": @[@"r-1", @"r-2"]}, @"news": @[]};
    [app refreshStatus];
    assert(!app.center.taken);
    page.look = @{@"seen": @{@"who": @"owner", @"asked": @[@"r-2"]}, @"news": @[]};
    [app refreshStatus];
    assert([app.center.taken isEqual:@[@"needs-r-1"]]);

    // A press opens the chat. A notice of another folder opens nothing and says where the chat is, and a page that is not on the list opens nothing.
    [app openNotice:notice.content.userInfo];
    assert([page.asked isEqual:@"http://127.0.0.1:3232/console/chat?chat=chat-one-1"]);
    page.asked = nil;
    app.folder = @"/another";
    [app openNotice:notice.content.userInfo];
    assert([app.told.lastObject isEqual:@"Choose File, My Workspace."]);
    app.folder = nil;
    [app openNotice:@{@"folder": @"/Users/me/Shop", @"page": @"chat?chat=chat-one-1"}];
    assert([app.told.lastObject containsString:@"open “Shop”"]);
    app.mode = @"demo";
    [app openNotice:notice.content.userInfo];
    assert([app.told.lastObject containsString:@"Open My Workspace"]);
    app.mode = @"workspace";
    [app openNotice:@{@"folder": @"", @"page": @"https://example.com/"}];
    assert(!page.asked && !AMCWaitingPage);

    // While nobody is signed in the page waits.
    id signedIn = page.status;
    page.status = nil;
    [app openNotice:notice.content.userInfo];
    assert(!page.asked && AMCWaitingPage);
    page.status = signedIn;
    page.look = @{@"seen": @{@"who": @"owner"}, @"news": @[]};
    [app refreshStatus];
    assert([page.asked hasSuffix:@"chat?chat=chat-one-1"] && !AMCWaitingPage);
    page.asked = nil;
    [app goTo:@"approvals"];
    page.asked = nil;
    app.busy = YES;
    [app goTo:@"approvals"];
    AMCWaitingSince = [NSDate dateWithTimeIntervalSinceNow:-700]; // long forgotten
    app.busy = NO;
    [app refreshStatus];
    assert(!page.asked && !AMCWaitingPage);

    // An answer that comes after AMC stopped here belongs to the workspace before. The next look only remembers.
    NSUInteger shown = app.center.shown.count;
    page.look = @{@"seen": @{@"who": @"owner"}, @"news": @[@{@"id": @"late", @"page": @"approvals", @"title": @"", @"text": @"Late"}]};
    page.slow = YES;
    [app refreshStatus];
    app.studioURL = nil;
    [app clearStatus];
    assert(!AMCWork && !AMCLastLook);
    page.later();
    assert(app.center.shown.count == shown && !AMCLastLook);
    app.studioURL = @"http://127.0.0.1:3232/console/";
    page.slow = NO;
    page.look = @{@"seen": @{}, @"news": @[]};
    page.given = nil;
    [app refreshStatus];
    assert([page.given[@"before"] isEqual:NSNull.null]);
    app.mode = @"demo";
    page.given = nil;
    [app refreshStatus];
    assert(!page.given);
    app.mode = @"workspace";

    // Two readings without an answer end what macOS was told.
    [app refreshStatus];
    assert(AMCWork);
    page.status = nil;
    [app refreshStatus];
    assert(AMCWork);
    [app refreshStatus];
    assert(!AMCWork && !AMCActivityFor(@0, YES, YES) && !AMCActivityFor(@1, NO, NO) && !AMCActivityFor(nil, YES, YES));
    assert(AMCActivityFor(@1, NO, YES) == NSActivityUserInitiated && AMCActivityFor(@1, YES, YES) == NSActivityUserInitiated);

    // Awake: only while an agent works, and the menu says so.
    [app choose:@"on" for:@"computer.keep-awake" done:^(NSString *why) { assert(!why); }];
    assert(!app.keepsAwake);
    page.status = signedIn;
    [app refreshStatus];
    assert(app.keepsAwake && [[(id)app.statusItem menu] indexOfItemWithTitle:@"Keeping this Mac awake"] >= 0);
    page.status = @{@"working": @3, @"busy": @0};
    [app refreshStatus];
    assert(!app.keepsAwake && [[(id)app.statusItem menu] indexOfItemWithTitle:@"Keeping this Mac awake"] < 0);

    // The menu cannot count what works, but a chat of mine is being answered.
    page.status = @{@"busy": @1, @"who": @"owner"};
    [app refreshStatus];
    assert(app.keepsAwake);

    // The sign-in ended while AMC watched a chat: one notice, and a press on it opens AMC. In front the page itself says it.
    shown = app.center.shown.count;
    page.status = @{@"signedOut": @YES};
    [app refreshStatus];
    [app refreshStatus];
    assert(app.center.shown.count == shown + 1 && [app.center.shown.lastObject.content.body containsString:@"Sign in"] && !app.keepsAwake);
    [app openNotice:app.center.shown.lastObject.content.userInfo];
    assert(!page.asked);
    page.status = @{@"busy": @1, @"who": @"owner"};
    [app refreshStatus];
    app.front = YES;
    page.status = @{@"signedOut": @YES};
    [app refreshStatus];
    app.front = NO;
    page.status = @{@"busy": @0, @"who": @"owner"};
    [app refreshStatus];
    page.status = @{@"signedOut": @YES};
    [app refreshStatus];
    assert(app.center.shown.count == shown + 1);

    // When the app starts it hears the notices, the menu Services finds it, and the key of last time is its key again.
    method_exchangeImplementations(class_getClassMethod(NSStatusBar.class, @selector(systemStatusBar)), class_getClassMethod(NSStatusBar.class, @selector(noBar)));
    app.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 400, 300) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
    app.store.kept[AMCQuickKeyChoice] = @"option-space";
    [app installStatus];
    assert(app.center.delegate == app && NSApp.servicesProvider == app && app.key == AMCKeyModifiers(@"option-space") && app.key);
    page.status = signedIn;
    [app refreshStatus];
    page.asked = nil;
    __block BOOL heard = NO;
    Press *pressed = [Press new];
    pressed.request = notice;
    [app.center.delegate userNotificationCenter:(id)app.center didReceiveNotificationResponse:(id)pressed withCompletionHandler:^{ heard = YES; }];
    turn();
    assert(heard && [page.asked hasSuffix:@"chat?chat=chat-one-1"]);

    // Every 30 seconds, and every 5 while AMC watches work, but never a new reading over a slow one.
    assert(AMCReadAt(6, NO, NO) && AMCReadAt(6, NO, YES) && !AMCReadAt(1, NO, NO) && AMCReadAt(1, YES, NO) && !AMCReadAt(1, YES, YES));
  }
  puts("The notices are right");
  return 0;
}
