#include "capture.hpp"
namespace photoshoot {
Image capture(const GraphicsCaptureItem& item){
 Image im;
 dimensions(item.Size().Width, item.Size().Height);
  com_ptr<ID3D11Device> device;com_ptr<ID3D11DeviceContext> ctx;D3D_FEATURE_LEVEL level;
  check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,device.put(),&level,ctx.put()));
  com_ptr<IInspectable> inspectable;check_hresult(CreateDirect3D11DeviceFromDXGIDevice(device.as<IDXGIDevice>().get(),inspectable.put()));auto rd=inspectable.as<IDirect3DDevice>();
  auto pool=Direct3D11CaptureFramePool::CreateFreeThreaded(rd,DirectXPixelFormat::B8G8R8A8UIntNormalized,2,item.Size());
  auto session=pool.CreateCaptureSession(item);
  Finally close{[&]{session.Close();pool.Close();}};
  session.IsCursorCaptureEnabled(false);
  if(winrt::Windows::Foundation::Metadata::ApiInformation::IsPropertyPresent(L"Windows.Graphics.Capture.GraphicsCaptureSession",L"IncludeSecondaryWindows"))session.IncludeSecondaryWindows(false);
  session.StartCapture();auto deadline=Clock::now()+std::chrono::milliseconds(650);
  while(Clock::now()<deadline){
   auto frame=pool.TryGetNextFrame();if(!frame){Sleep(4);continue;}
   Finally closeFrame{[&]{frame.Close();}};
   auto size=frame.ContentSize(); dimensions(size.Width,size.Height);
   com_ptr<ID3D11Texture2D> src;check_hresult(frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>()->GetInterface(__uuidof(ID3D11Texture2D),src.put_void()));
   D3D11_TEXTURE2D_DESC desc{};src->GetDesc(&desc);
   require(desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM && desc.Width >= UINT(size.Width) && desc.Height >= UINT(size.Height), "SURFACE_MISMATCH");
   require(size.Width == item.Size().Width && size.Height == item.Size().Height, "WINDOW_SIZE_CHANGED");
   desc.Width=size.Width;desc.Height=size.Height;desc.Usage=D3D11_USAGE_STAGING;desc.BindFlags=0;desc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;desc.MiscFlags=0;desc.ArraySize=1;desc.MipLevels=1;
   com_ptr<ID3D11Texture2D> dst;check_hresult(device->CreateTexture2D(&desc,nullptr,dst.put()));
   D3D11_BOX box{0,0,0,(UINT)size.Width,(UINT)size.Height,1};ctx->CopySubresourceRegion(dst.get(),0,0,0,0,src.get(),0,&box);
   D3D11_MAPPED_SUBRESOURCE map{};check_hresult(ctx->Map(dst.get(),0,D3D11_MAP_READ,0,&map));
   Finally unmap{[&]{ctx->Unmap(dst.get(),0);}};
   require(map.RowPitch >= UINT(size.Width)*4, "SURFACE_MISMATCH");
   im.w=size.Width;im.h=size.Height;im.pixels.resize(size_t(im.w)*im.h*4);
   for(int y=0;y<im.h;y++)memcpy(im.pixels.data()+y*im.w*4,(uint8_t*)map.pData+y*map.RowPitch,im.w*4);

  }
  require(!im.pixels.empty(), "FRAME_TIMEOUT");
  return im;
}
}
