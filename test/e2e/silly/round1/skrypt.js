function oblicz() {
    var liczba = document.getElementByID('liczba').value;
    var wynik = document.getElementById('wynk');
    if (liczba = 0) {
        wynik.innerHtml = 'Zero';
    }
    console.log(liczba.lenght);
    document.getElementById('#baner').style.color = 'red';
}
document.getElementById('przycisk').addEventListener('onclick', oblicz());
