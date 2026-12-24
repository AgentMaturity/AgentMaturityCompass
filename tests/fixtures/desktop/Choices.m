// The choices for this Mac without macOS: the login item and the preferences are stand-ins, so nothing starts with this Mac afterwards.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface LoginItem : NSObject
@property SMAppServiceStatus status, next; // `next`: what macOS makes of a registration
@property NSUInteger registered, removed;
@end
@implementation LoginItem
- (BOOL)registerAndReturnError:(NSError **)error { self.registered++; self.status = self.next; return self.next == SMAppServiceStatusEnabled; }
- (BOOL)unregisterAndReturnError:(NSError **)error { self.removed++; self.status = SMAppServiceStatusNotRegistered; return YES; }
@end
@interface Choices : NSObject
@property (strong) NSMutableDictionary *kept;
@end
@implementation Choices
- (NSString *)stringForKey:(NSString *)key { return self.kept[key]; }
- (void)setObject:(id)value forKey:(NSString *)key { self.kept[key] = value; }
- (NSInteger)integerForKey:(NSString *)key { return [self.kept[key] integerValue]; }
- (void)setInteger:(NSInteger)value forKey:(NSString *)key { self.kept[key] = @(value); }
- (BOOL)boolForKey:(NSString *)key { return [self.kept[key] boolValue]; }
- (void)setBool:(BOOL)value forKey:(NSString *)key { self.kept[key] = @(value); }
@end
@interface Thing : NSObject // a window, a page, a frame, a message and the picture in the menu bar
@property (getter=isVisible) BOOL visible;
@property BOOL isMainFrame;
@property (strong) id attachedSheet, webView, frameInfo, body;
@property (strong) NSURLRequest *request;
@property (copy) NSURL *URL;
@property (copy) NSString *name;
@property NSWindowLevel level;
@property double pageZoom;
@end
@implementation Thing
@end
@interface TestApp : AMCStudioDelegate
@property (strong) Choices *store;
@property (strong) LoginItem *item;
@property BOOL away;
@property NSUInteger opened;
@end
@implementation TestApp
- (NSUserDefaults *)choices { return (id)self.store; }
- (SMAppService *)loginItem { return (id)self.item; }
- (void)showLoginItems { self.opened++; }
- (BOOL)atHome { return !self.away; }
- (void)mayNotify:(void (^)(BOOL))done { assert(!"the page may not ask macOS for notices"); }
- (void)refreshStatus {}
@end

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestApp *app = [TestApp new];
    app.store = [Choices new];
    app.store.kept = [NSMutableDictionary dictionary];
    app.item = [LoginItem new];
    Thing *window = [Thing new], *page = [Thing new], *picture = [Thing new], *frame = [Thing new];
    app.window = (id)window;
    app.webView = (id)page;
    app.statusItem = (id)picture;
    window.visible = YES;
    app.mode = @"workspace";
    app.studioURL = @"http://127.0.0.1:3232/console/";
    page.URL = [NSURL URLWithString:@"http://127.0.0.1:3232/console/settings#computer"];
    frame.isMainFrame = YES;
    frame.request = [NSURLRequest requestWithURL:page.URL];
    __block NSDictionary *now;
    __block NSString *problem;
    void (^ask)(id) = ^(id body) {
      Thing *message = [Thing new];
      message.name = @"amcMac"; message.webView = page; message.frameInfo = frame; message.body = body;
      __block NSUInteger answers = 0;
      now = nil; problem = nil;
      [app userContentController:(id)NSNull.null didReceiveScriptMessage:(id)message replyHandler:^(id value, NSString *why) { now = value; problem = why; answers++; }];
      assert(answers == 1 && !now == (problem != nil));
    };

    // What counts before a person chooses.
    ask(@{});
    assert([now isEqual:(@{@"start.at-login": @"off", @"start.on-quit": @"ask", @"computer.keep-awake": @"off", @"window.menu-bar": @"on", @"window.on-top": @"off"})]);
    assert(!app.item.registered && !app.store.kept.count);

    // Each choice does what it says, and the quit question reads the same number as before.
    ask(@{@"name": @"start.on-quit", @"value": @"keep"});
    assert([now[@"start.on-quit"] isEqual:@"keep"] && [app.store integerForKey:AMCQuitChoiceKey] == 2);
    ask(@{@"name": @"start.on-quit", @"value": @"stop"});
    assert([app.store integerForKey:AMCQuitChoiceKey] == 1);
    ask(@{@"name": @"start.on-quit", @"value": @"ask"});
    assert([app.store integerForKey:AMCQuitChoiceKey] == 0);
    ask(@{@"name": @"window.on-top", @"value": @"on"});
    assert([now[@"window.on-top"] isEqual:@"on"] && window.level == NSFloatingWindowLevel);
    assert(picture.visible);
    ask(@{@"name": @"window.menu-bar", @"value": @"off"});
    assert(!picture.visible);

    // The start with this Mac is what macOS says it is.
    app.item.next = SMAppServiceStatusEnabled;
    ask(@{@"name": @"start.at-login", @"value": @"on"});
    assert([now[@"start.at-login"] isEqual:@"on"] && app.item.registered == 1);
    ask(@{@"name": @"start.at-login", @"value": @"off"});
    assert([now[@"start.at-login"] isEqual:@"off"] && app.item.removed == 1);
    app.item.next = SMAppServiceStatusRequiresApproval;
    ask(@{@"name": @"start.at-login", @"value": @"on"});
    assert([problem containsString:@"Login Items"] && app.opened == 1);
    app.item.next = SMAppServiceStatusNotFound;
    ask(@{@"name": @"start.at-login", @"value": @"on"});
    assert([problem containsString:@"Applications folder"] && app.opened == 1);
    app.away = YES;
    ask(@{@"name": @"start.at-login", @"value": @"on"});
    assert([problem containsString:@"Applications folder"] && app.item.registered == 3);

    // Only fixed names and values.
    NSDictionary *before = [app.store.kept copy];
    for (id odd in @[@{@"name": @"AMCFolder", @"value": @"/"}, @{@"name": @"messages.needs-me", @"value": @"on"}, @{@"name": @"window.on-top", @"value": @"maybe"},
        @{@"name": @"window.on-top", @"value": @1}, @{@"name": @[], @"value": @"on"}, @{@"name": @"window.on-top"}, @{@"name": @"window.on-top", @"value": @"off", @"more": @1}, @"window.on-top", @3]) {
      ask(odd);
      assert(problem && [app.store.kept isEqual:before]);
    }
    // Only the settings page of the open workspace, in the main frame of the window.
    void (^refused)(void) = ^{ ask(@{@"name": @"window.on-top", @"value": @"off"}); assert(problem && [app.store.kept isEqual:before]); };
    frame.isMainFrame = NO; refused(); frame.isMainFrame = YES;
    NSURL *settings = page.URL;
    for (NSString *other in @[@"http://127.0.0.1:3232/console/chat", @"http://127.0.0.1:9/console/settings", @"https://example.com/console/settings"]) {
      page.URL = [NSURL URLWithString:other]; refused();
    }
    page.URL = settings;
    app.mode = @"demo"; refused(); app.mode = @"workspace";
    window.visible = NO; refused(); window.visible = YES;
    ask(@{@"name": @"window.on-top", @"value": @"off"});
    assert(!problem);
  }
  puts("The choices are right");
  return 0;
}
