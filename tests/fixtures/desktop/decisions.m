// Headless. No NSApplication, WebKit, credentials or windows.
#import "../../../scripts/desktop/StudioStart.h"
#include <assert.h>
#import "../../../scripts/desktop/StudioWindow.h"
int main(void) {
  @autoreleasepool {
    assert(AMCTicks(@"Checking AMC on this computer") == 6);
    assert(AMCTicks(@"Making your workspace") == 13);
    assert(AMCTicks(@"Preparing your seal") == 19);
    assert(AMCTicks(@"Starting the record book") == 26);
    assert(AMCTicks(@"Opening your workspace") == 32);
    assert(NSEqualSizes(AMCFirstSize(NSMakeSize(1920,1080)), NSMakeSize(1280,820)));
    assert(NSEqualSizes(AMCFirstSize(NSMakeSize(1366,700)), NSMakeSize(1280,700)));
    assert(NSEqualSizes(AMCFirstSize(NSMakeSize(1024,700)), NSMakeSize(1024,700)));
    assert(!AMCBrowserLink([NSURL URLWithString:@"file:///anything"]));
    assert(!AMCBrowserLink([NSURL URLWithString:@"https://example.com/#owner=redacted"]));
    assert(AMCBrowserLink([NSURL URLWithString:@"https://example.com/"]));
    for (NSString *link in @[@"https://example.com/#page&start=test", @"https://example.com/?owner=test",
                             @"https://example.com/#%73tart=test", @"https://user@example.com/"])
      assert(!AMCBrowserLink([NSURL URLWithString:link]));
    assert(AMCAskBeforeQuit(1, nil));
    assert(AMCAskBeforeQuit(1, @1));
    assert(AMCAskBeforeQuit(0, @0));
    assert(!AMCAskBeforeQuit(1, @0));
    assert(!AMCAskBeforeQuit(2, nil));
    assert(AMCFollowLink(YES, YES, @"GET", NO));
    assert(!AMCFollowLink(NO, YES, @"GET", NO));
    assert(!AMCFollowLink(YES, NO, @"GET", NO));
    assert(!AMCFollowLink(YES, YES, @"POST", NO));
    assert(!AMCFollowLink(YES, YES, @"GET", YES));
    NSString *base = @"http://127.0.0.1:46523/console/";
    NSString *link = [base stringByAppendingFormat:@"chat#start=%@", [@"x" stringByPaddingToLength:32 withString:@"a" startingAtIndex:0]];
    NSURL *root = AMCStartBase(link);
    assert([root.absoluteString isEqual:base] && !root.fragment);
    assert(!AMCStartBase([link stringByAppendingString:@"&more"]));
    assert(!AMCStartBase([link stringByReplacingOccurrencesOfString:@"127.0.0.1" withString:@"example.com"]));
    assert(!AMCStartBase([link stringByReplacingOccurrencesOfString:@"start" withString:@"owner"]));
    assert(AMCAccountLink([NSURL URLWithString:[base stringByAppendingString:@"keep-my-work"]],root));
    assert(!AMCAccountLink([NSURL URLWithString:@"http://127.0.0.1:46524/console/keep-my-work"],root));
    assert(!AMCAccountLink([NSURL URLWithString:[base stringByAppendingString:@"keep-my-work?yes"]],root));
    assert(AMCTicks(@"Stopping AMC") == 0);
    assert([AMCProblem(@"AMC needs Node.js 22 or newer")[1] isEqual:@"Get Node.js"]);
    assert([AMCProblem(@"This AMC Preview is incomplete.")[1] isEqual:@"Get AMC"]);
    assert([AMCProblem(@"Unlock your login keychain, then click Retry.")[1] isEqual:@"Open Keychain Access"]);
    assert([AMCProblem(@"This workspace does not match your trusted recorder.")[1] isEqual:@"Show Workspace"]);
    assert([AMCProblem(@"AMC could not start: private detail")[0] rangeOfString:@"private"].location == NSNotFound);
    assert([AMCProblem(@"Installing AMC failed: npm")[0] containsString:@"internet"]);
    assert([AMCProblem(@"The previous preview is still running.")[0] containsString:@"Stop"]);
    NSDictionary *recoveries = @{
      @"Get AMC": @[@"The files inside AMC Preview have changed. Open an intact copy.",
        @"AMC cannot stop Studio because the runtime is incomplete.", @"Cannot verify this preview's identity.",
        @"This app is missing its AMC package. Download the app again.", @"Could not run the AMC launcher"],
      @"Get Node.js": @[@"AMC needs npm, which comes with Node.js"],
      @"Open Keychain Access": @[@"The trusted recorder is missing from Keychain.",
        @"AMC could not save the recorder in Keychain.", @"In Keychain Access, update amc-console for this workspace."],
      @"Show Workspace": @[@"Your owner account is missing. Restore your original workspace to continue.",
        @"The new workspace folder contains other files.", @"AMC could not verify the new recorder against its private signing key."],
      @"Show Logs": @[@"Your workspace has a vault, but its passphrase is not in your macOS Keychain.",
        @"AMC could not create your owner account."],
      @"Quit AMC": @[@"The console address changed.", @"AMC could not verify your running workspace.",
        @"AMC could not confirm which program opened your local console."],
      @"Retry": @[@"AMC could not check the running process. Check your system permissions and try again.",
        @"AMC cannot write to your home folder. Check free space and folder permissions.",
        @"AMC could not find your home folder. Sign in to this computer again.",
        @"AMC Studio is still stopping.", @"AMC did not finish starting within 5 minutes.",
        @"AMC could not create the workspace.", @"Another program uses port 49129. Quit that program."]
    };
    // The name of a folder can hold any word. It never changes the way out.
    NSString *words = @"The app does not have the passphrase of this folder. Type cd '/x/Restore incomplete keychain'";
    assert([AMCProblem(words)[0] isEqual:words] && [AMCProblem(words)[1] isEqual:@"Retry"]);
    for (NSString *folder in @[@"This folder is not there any more.", @"This folder is closed for AMC.", @"This folder belongs to somebody else.",
                               @"AMC needs a folder of its own.", @"AMC cannot write to this folder."])
      assert([AMCProblem(folder)[0] isEqual:folder] && [AMCProblem(folder)[1] isEqual:@"Open My Workspace"]);
    for (NSString *action in recoveries) {
      for (NSString *problem in recoveries[action]) {
        NSArray *result = AMCProblem(problem);
        if (![result[1] isEqual:action]) fprintf(stderr, "Wrong recovery for %s\n", problem.UTF8String);
        assert([result[0] length] && [result[1] isEqual:action]);
      }
    }
  }
  puts("Desktop decisions passed");
}
