#import "browser_pages.h"

#import <AuthenticationServices/AuthenticationServices.h>
#import <SafariServices/SafariServices.h>

/** `#rrggbb`, or nil. */
static UIColor *colorOf(NSString *text) {
	unsigned value = 0;
	if (text.length != 7 || ![text hasPrefix:@"#"] || ![[NSScanner scannerWithString:[text substringFromIndex:1]] scanHexInt:&value]) {
		return nil;
	}
	return [UIColor colorWithRed:((value >> 16) & 255) / 255.0 green:((value >> 8) & 255) / 255.0 blue:(value & 255) / 255.0 alpha:1];
}

@interface VGIBrowserPages () <ASWebAuthenticationPresentationContextProviding, SFSafariViewControllerDelegate, UIAdaptivePresentationControllerDelegate>
@end

@implementation VGIBrowserPages {
	VGIReport _report;
	void (^_link)(NSString *);
	NSInteger _page;
	ASWebAuthenticationSession *_session;
}

- (instancetype)initWithReport:(VGIReport)report link:(void (^)(NSString *))link {
	if ((self = [super init])) {
		_report = [report copy];
		_link = [link copy];
	}
	return self;
}

- (void)open:(NSInteger)page url:(NSString *)address color:(NSString *)color scheme:(NSString *)scheme {
	NSURL *url = [NSURL URLWithString:address];
	// SFSafariViewController ends the app for another scheme.
	if (!url || ![@[ @"http", @"https" ] containsObject:url.scheme.lowercaseString ?: @""]) {
		[self fail:page error:@"The address is not a web page."];
		return;
	}
	_page = page;
	if (scheme.length > 0) {
		[self openSession:page url:url scheme:scheme];
		return;
	}
	UIViewController *presenter = vgi::presenter();
	if (!presenter) {
		[self fail:page error:@"The app has no window."];
		return;
	}
	SFSafariViewController *safari = [[SFSafariViewController alloc] initWithURL:url];
	safari.preferredBarTintColor = colorOf(color);
	safari.delegate = self;
	[presenter presentViewController:safari animated:YES completion:nil];
	// A swipe down closes the page without a call of the delegate above.
	safari.presentationController.delegate = self;
}

- (void)openSession:(NSInteger)page url:(NSURL *)url scheme:(NSString *)scheme {
	__weak VGIBrowserPages *weakSelf = self;
	_session = [[ASWebAuthenticationSession alloc] initWithURL:url callbackURLScheme:scheme completionHandler:^(NSURL *result, NSError *error) {
		dispatch_async(dispatch_get_main_queue(), ^{
			[weakSelf session:page ended:result error:error];
		});
	}];
	_session.presentationContextProvider = self;
	if (![_session start]) {
		_session = nil;
		[self fail:page error:@"iOS did not open the page."];
	}
}

- (void)session:(NSInteger)page ended:(NSURL *)result error:(NSError *)error {
	_session = nil;
	if (result) {
		_link(result.absoluteString);
	} else if (error && !([error.domain isEqualToString:ASWebAuthenticationSessionErrorDomain] && error.code == ASWebAuthenticationSessionErrorCodeCanceledLogin)) {
		[self fail:page error:error.localizedDescription];
		return;
	}
	[self returned:page];
}

- (void)fail:(NSInteger)page error:(NSString *)error {
	_report(@{ @"id" : @(page), @"state" : @"failed", @"error" : error });
}

- (void)returned:(NSInteger)page {
	_report(@{ @"id" : @(page), @"state" : @"returned" });
}

- (void)safariViewControllerDidFinish:(SFSafariViewController *)controller {
	[self returned:_page];
}

- (void)presentationControllerDidDismiss:(UIPresentationController *)controller {
	[self returned:_page];
}

- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
	return vgi::game().view.window;
}

@end
