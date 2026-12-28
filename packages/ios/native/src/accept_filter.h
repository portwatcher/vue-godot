#import <Foundation/Foundation.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

/** The `accept` list of an HTML file input: MIME types, `image` wildcards and file name extensions, separated by commas. */
@interface VGIAcceptFilter : NSObject

- (instancetype)initWithList:(NSString *)accept;

/** Only pictures and videos: the photo picker can answer. */
@property(nonatomic, readonly) BOOL isVisualMedia;
@property(nonatomic, readonly) BOOL takesImages;
@property(nonatomic, readonly) BOOL takesVideos;
/** The types to ask the document picker for. */
@property(nonatomic, readonly) NSArray<UTType *> *types;

- (BOOL)matches:(NSString *)name type:(NSString *)mime;

/** The MIME type of a file name; empty when iOS does not know it, as in a browser. */
+ (NSString *)mimeOfName:(NSString *)name;
/** A name from another app as a plain file name: no folders, no control characters, not too long. */
+ (NSString *)safeFileName:(NSString *)name;

@end
