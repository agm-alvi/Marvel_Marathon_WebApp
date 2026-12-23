FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY MarvelMarathon.csproj .
RUN dotnet restore
COPY . .
RUN dotnet publish --no-restore -c Release -o /app

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=build /app .
# Mount a persistent disk at /data. Accounts and progress are lost without one.
ENV DataDir=/data
# Hosts terminate HTTPS in front of the container; trust their forwarded client address and scheme.
ENV ASPNETCORE_FORWARDEDHEADERS_ENABLED=true
EXPOSE 8080
# Hosts such as Railway and Render choose the port through PORT.
CMD ["sh", "-c", "exec dotnet MarvelMarathon.dll --urls http://0.0.0.0:${PORT:-8080}"]
