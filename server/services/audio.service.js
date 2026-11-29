import cloudinary from "cloudinary";

cloudinary.v2.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export async function uploadAudioFile(filePath) {
  return cloudinary.v2.uploader.upload(filePath, {
    resource_type: "video",
    folder: "music-hub/audio",
  });
}

export async function destroyAudioAsset(publicId) {
  return cloudinary.v2.uploader.destroy(publicId, {
    resource_type: "video",
  });
}
