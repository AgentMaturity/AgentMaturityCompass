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
@property (strong) Place *backItem, *forwardItem;
@property (copy) NSString *asked;
@property NSUInteger went;
@end
@implementation Page
- (id)backForwardList { return self; }
- (void)goBack { self.went++; }
- (void)goForward { self.went++; }
- (void)loadRequest:(NSURLRequest *)request { self.asked = request.URL.absoluteString; }
@end
@interface Frame : NSObject
@property BOOL visible;
@property NSInteger level;
@property (strong) id attachedSheet;
@end
@implementation Frame
- (BOOL)isVisible { return self.visible; }
- (void)makeKeyAndOrderFront:(id)sender { self.visible = YES; }
@end
// Stands in for the preferences of the app, so that a test leaves nothing on the Mac.
@interface Choices : NSObject
@property (strong) NSMutableDictionary *kept;
@end
@implementation Choices
- (NSInteger)integerForKey:(NSString *)key { return [self.kept[key] integerValue]; }
- (BOOL)boolForKey:(NSString *)key { return [self.kept[key] boolValue]; }
- (void)setInteger:(NSInteger)value forKey:(NSString *)key { self.kept[key] = @(value); }
- (void)setBool:(BOOL)value forKey:(NSString *)key { self.kept[key] = @(value); }
@end
@interface TestApp : AMCStudioDelegate
@property (strong) Choices *store;
@end
@implementation TestApp
- (NSUserDefaults *)choices { return (id)self.store; }
- (void)openAMC:(id)sender { [self.window makeKeyAndOrderFront:nil]; }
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
    walk(menu, ^(NSMenuItem *item) { assert(item.action && (!item.target || [item.target respondsToSelector:item.action])); });
    assert([find(menu, @"New Chat").representedObject isEqual:@"chat?chat=new"]);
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
    NSArray *needs = @[@"New Chat", @"Settings…", @"Back", @"Forward", @"Bigger", @"Smaller", @"Open in Browser", @"Reload", @"Stop AMC", @"Try the Demo"];
    for (NSString *title in needs) assert(![app validateMenuItem:find(menu, title)]);
    for (NSMenuItem *item in [app applicationDockMenu:NSApp].itemArray) assert(!item.enabled);

    app.busy = NO;
    app.mode = @"workspace";
    app.studioURL = @"http://127.0.0.1:3232/console/";
    app.overlay.hidden = YES;
    window.visible = YES;
    page.URL = [NSURL URLWithString:@"http://127.0.0.1:3232/console/home"];
    for (NSString *title in @[@"New Chat", @"Settings…", @"Bigger", @"Smaller", @"Open in Browser", @"Reload", @"Stop AMC"])
      assert([app validateMenuItem:find(menu, title)]);
    for (NSMenuItem *item in [app applicationDockMenu:NSApp].itemArray) assert(item.enabled);
    window.attachedSheet = app;
    for (NSString *title in needs) assert(![app validateMenuItem:find(menu, title)]);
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
    for (NSString *other in @[@"users", @"chat", @"https://example.com/", @"chat?chat=new&x=1", @"../"]) {
      NSMenuItem *item = [NSMenuItem new];
      item.representedObject = other;
      [app openPage:item];
      assert(!page.asked);
    }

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
    [app keepOnTop:top];
    assert([app validateMenuItem:top] && top.state == NSControlStateValueOn && window.level == NSFloatingWindowLevel);
    [app keepOnTop:top];
    assert([app validateMenuItem:top] && top.state == NSControlStateValueOff && window.level == NSNormalWindowLevel);
  }
  puts("The menu is right");
  return 0;
}
