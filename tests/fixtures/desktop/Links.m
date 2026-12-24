// Links to the Mac app without macOS: nothing is registered, and a stand-in answers the question about the words.
#define main AMCDesktopEntry
#import "../../../scripts/desktop/StudioApp.m"
#undef main
#undef NDEBUG
#include <assert.h>

@interface TestApp : AMCStudioDelegate
@property (strong) NSMutableArray<NSString *> *told, *went, *shown;
@property BOOL yes;
@end
@implementation TestApp
- (void)openAMC:(id)sender {}
- (void)tell:(NSString *)message detail:(NSString *)detail { [self.told addObject:message]; }
- (void)goTo:(NSString *)page words:(NSString *)words { [self.went addObject:words ? [NSString stringWithFormat:@"%@ + %@", page, words] : page]; }
- (BOOL)mayPutIn:(NSString *)words { [self.shown addObject:words]; return self.yes; }
@end

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSDictionary *(^place)(NSString *) = ^(NSString *link) { return AMCLinkPlace([NSURL URLWithString:link]); };
    NSString *longest = [@"" stringByPaddingToLength:5000 withString:@"a" startingAtIndex:0];
    NSDictionary *places = @{@"amc://chat/new": @"chat?chat=new", @"AMC://approvals": @"approvals", @"amc://evidence": @"evidence", @"amc://settings": @"settings",
      @"amc://chat/drafts/12345678-abcd": @"chat?agent=drafts&chat=12345678-abcd",
      @"amc://chat/6feb169f-bda7-40e6": @"chat?chat=6feb169f-bda7-40e6"};
    for (NSString *link in places) assert([place(link) isEqual:@{@"page": places[link]}]);
    NSDictionary *words = place(@"amc://chat/new?text=Is%20it%20open%3F%0A1%2B1%20%26%20more");
    assert([words isEqual:(@{@"page": @"chat?chat=new", @"words": @"Is it open?\n1+1 & more"})]);
    assert([place(@"amc://chat/new?text=a%E2%80%AEb%00c")[@"words"] isEqual:@"abc"]); // the question shows what goes in
    // Nothing pushes the end of the words out of sight.
    assert([place([NSString stringWithFormat:@"amc://chat/new?text=Hello%@Delete%@all", [@"" stringByPaddingToLength:360 withString:@"%20%C2%A0%0A" startingAtIndex:0], [@"" stringByPaddingToLength:900 withString:@"%E2%A0%80" startingAtIndex:0]])[@"words"] isEqual:@"Hello\n\nDelete    all"]);
    assert([place(@"amc://chat/new?text=a%0A%0A%20%20b")[@"words"] isEqual:@"a\n\n  b"]);
    assert([place([@"amc://chat/new?text=" stringByAppendingString:longest])[@"words"] isEqual:longest]);

    NSArray *refused = @[@"amc-preview://chat/new", @"https://chat/new", @"file:///chat/new", @"amc:chat/new", @"amc://", @"amc://chat", @"amc://chat/", @"amc:///chat/new",
      @"amc://chat/new/", @"amc://chat/short", @"amc://chat/12345678/9", @"amc://chat/Drafts/12345678", @"amc://chat/new/12345678/1", @"amc://chat/../12345678", @"amc://chat/a%26chat%3D1/12345678", @"amc://chat/12345678%2F9", @"amc://chat/12345678%0A", @"amc://chat/..%2Fusers", @"amc://chat/../users", @"amc://chat/12345678?text=a", @"amc://chat/12345678&x=1",
      @"amc://chat/new?text=a&text=b", @"amc://chat/new?text=a&folder=/", @"amc://chat/new?folder=/Users", @"amc://chat/new?ai=codex", @"amc://chat/new?", @"amc://chat/new?text", @"amc://chat/new?text=%20",
      @"amc://chat/new?chat=new&start=1", @"amc://chat/new#start=1", @"amc://approvals?yes=1", @"amc://approvals/1", @"amc://settings#computer", @"amc://users", @"amc://assets/desktop-check.html", @"amc://check", @"amc://agent/default", @"amc://127.0.0.1:3232/console",
      @"amc://me@approvals", @"amc://me:pass@approvals", @"amc://approvals:80", [[@"amc://chat/new?text=" stringByAppendingString:longest] stringByAppendingString:@"a"]];
    for (NSString *link in refused) if (place(link)) { fprintf(stderr, "opened %s\n", [link substringToIndex:MIN(80, link.length)].UTF8String); return 1; }
    assert(!AMCLinkPlace(nil));

    TestApp *app = [TestApp new];
    app.told = [NSMutableArray array]; app.went = [NSMutableArray array]; app.shown = [NSMutableArray array];
    app.mode = @"workspace";
    void (^press)(NSArray *) = ^(NSArray *links) {
      NSUInteger before = app.went.count + app.told.count + app.shown.count;
      for (NSString *link in links) [app application:NSApp openURLs:@[[NSURL URLWithString:link]]];
      assert(app.went.count + app.told.count + app.shown.count == before); // nothing happens inside of the start of the app
      [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.05]];
    };
    press(@[@"amc://settings", @"amc://approvals"]);
    assert([app.went isEqual:@[@"approvals"]] && !app.shown.count); // the last one counts
    press(@[@"amc://chat/new?text=hello"]);
    assert([app.shown isEqual:@[@"hello"]] && app.went.count == 1);
    app.yes = YES;
    press(@[@"amc://chat/new?text=hello"]);
    assert([app.went.lastObject isEqual:@"chat?chat=new + hello"] && !app.told.count);
    press(@[@"amc://users"]);
    assert([app.told isEqual:@[@"AMC does not know this link."]] && app.went.count == 2);
    app.mode = @"demo";
    press(@[@"amc://approvals"]);
    assert([app.told.lastObject isEqual:@"The demo opens no links."] && app.went.count == 2);

    // The question holds all the words. Escape means no, and Return alone does nothing.
    assert([[app questionAbout:@"one\ntwo"].informativeText isEqual:@"2 lines, 7 characters. Scroll to read all of them."]);
    assert([[app questionAbout:longest].informativeText hasPrefix:@"1 line, 5"]);
    NSAlert *question = [app questionAbout:longest];
    assert(((NSScrollView *)question.accessoryView).scrollerStyle == NSScrollerStyleLegacy);
    assert([question.buttons[0].title isEqual:@"Cancel"] && [question.buttons[0].keyEquivalent isEqual:@"\e"] && [question.buttons[1].title isEqual:@"Put Them In"] && !question.buttons[1].keyEquivalent.length);
    NSTextView *text = ((NSScrollView *)question.accessoryView).documentView;
    assert([text.string isEqual:longest] && !text.editable);
  }
  puts("The links are right");
  return 0;
}
